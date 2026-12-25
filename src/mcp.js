// Claude connector (MCP over Streamable HTTP) — lets Claude list accounts, add media,
// create/schedule posts and read analytics in SocialHub.
// URL: https://<your-domain>/mcp/<secret-token>   (token shown in Settings → Claude connector)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const db = require('./db');
const config = require('./config');
const settings = require('./settings');
const scheduler = require('./scheduler');
const { helpers } = require('./api');
const khutbah = require('./khutbah');

// ---------- token ----------
function getToken() { return settings.get('mcp_token'); }
function regenerateToken() {
  const t = crypto.randomBytes(24).toString('base64url');
  settings.set('mcp_token', t);
  return t;
}
function tokenOk(given) {
  const t = getToken();
  if (!t || !given) return false;
  const a = crypto.createHash('sha256').update(t).digest();
  const b = crypto.createHash('sha256').update(String(given)).digest();
  return crypto.timingSafeEqual(a, b);
}
const connectorUrl = () => (getToken() ? `${config.publicUrl}/mcp/${getToken()}` : null);

// ---------- helpers ----------
const ok = (data) => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] });
const fail = (msg) => ({ isError: true, content: [{ type: 'text', text: msg }] });
const fmt = (ms) => (ms ? new Date(ms).toISOString() : null);

function postSummary(p) {
  return {
    id: p.id, status: p.status, scheduled_at: fmt(p.scheduled_at), title: p.title || undefined,
    caption: p.caption, media: p.media.map((m) => ({ id: m.id, kind: m.kind, url: `${config.publicUrl}${m.url}` })),
    targets: p.targets.map((t) => ({
      account_id: t.account_id, account: t.account_name, platform: t.platform, status: t.status,
      permalink: t.permalink || undefined, error: t.error || undefined, published_at: fmt(t.published_at) || undefined,
    })),
  };
}

function isPrivateIp(ip) {
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l === '::1' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80')) return true;
    if (l.startsWith('::ffff:')) return isPrivateIp(l.slice(7));
    return false;
  }
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

async function downloadToLibrary(url, filename) {
  let u;
  try { u = new URL(url); } catch { throw new Error('Not a valid URL.'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http(s) links are supported.');
  const addrs = await dns.lookup(u.hostname, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error('That address is not allowed.');

  const res = await fetch(u, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status}).`);
  let mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!/^(image|video)\//.test(mime)) {
    // Some hosts (GitHub raw, Dropbox, S3) send application/octet-stream — fall back to the file extension
    const byExt = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
    mime = byExt[path.extname(u.pathname).toLowerCase()] || mime;
  }
  if (!/^(image|video)\//.test(mime)) throw new Error(`The link is not an image or video (got "${mime || 'unknown'}"). Use a direct file link.`);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > 2 * 1024 ** 3) throw new Error('File is larger than 2 GB.');

  const extFromMime = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'video/mp4': '.mp4', 'video/quicktime': '.mov' };
  const ext = extFromMime[mime] || path.extname(u.pathname).toLowerCase() || '';
  const stored = crypto.randomBytes(12).toString('hex') + ext;
  const dest = path.join(config.uploadDir, stored);
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(dest));
  const size = fs.statSync(dest).size;
  const kind = mime.startsWith('video/') ? 'video' : 'image';
  const id = db.prepare('INSERT INTO media (filename, original_name, mime, size, kind) VALUES (?,?,?,?,?)')
    .run(stored, filename || path.basename(u.pathname) || stored, mime, size, kind).lastInsertRowid;
  return { id, kind, mime, size, url: `${config.publicUrl}/media/${stored}` };
}

// ---------- server ----------
// Clients holding an older copy of the tool list send new list fields as JSON text.
const fromJson = (v) => { if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return v; } };

function buildServer() {
  const server = new McpServer({ name: 'SocialHub', version: '1.0.0' }, {
    instructions:
      'SocialHub is the user\'s own social media scheduler for Facebook Pages, Instagram and YouTube. ' +
      'Typical flow: list_accounts → add_media_from_url (or list_media for files the user uploaded in the app) → create_post. ' +
      'Times are ISO 8601; the user is in Asia/Dubai (UTC+4) unless they say otherwise. ' +
      'Before publishing now or scheduling, confirm the accounts, caption and time with the user. ' +
      'Instagram needs media (JPEG images or MP4 video); YouTube needs exactly one video and a title.',
  });

  server.registerTool('list_accounts', {
    title: 'List connected accounts',
    description: 'List the social accounts connected to SocialHub (id, platform, name). Use the ids in create_post.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => ok(db.prepare('SELECT * FROM accounts ORDER BY platform, name').all().map(helpers.publicAccount)
    .map(({ id, platform, name, username, active }) => ({ id, platform, name, username, active }))));

  server.registerTool('list_media', {
    title: 'List media library',
    description: 'List recent images/videos in the SocialHub media library (newest first).',
    inputSchema: { limit: z.number().int().min(1).max(100).optional().describe('Max items, default 20') },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ limit }) => ok(db.prepare('SELECT * FROM media ORDER BY created_at DESC LIMIT ?').all(limit || 20)
    .map((m) => ({ id: m.id, kind: m.kind, name: m.original_name, mime: m.mime, size: m.size, added: fmt(m.created_at), url: `${config.publicUrl}/media/${m.filename}` }))));

  server.registerTool('add_media_from_url', {
    title: 'Add media from a link',
    description: 'Download an image or video from a direct public http(s) link into the media library. Returns a media id for create_post. ' +
      'Links must point to the file itself (e.g. ending in .mp4/.jpg), not to a web page.',
    inputSchema: {
      url: z.string().url().describe('Direct link to the image or video file'),
      filename: z.string().optional().describe('Optional friendly name'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async ({ url, filename }) => {
    try { return ok(await downloadToLibrary(url, filename)); } catch (e) { return fail(e.message); }
  });

  server.registerTool('create_post', {
    title: 'Create, schedule or publish a post',
    description: 'Create a post for one or more accounts. when="draft" saves it, "schedule" queues it for scheduled_at, "now" publishes immediately. ' +
      'Validation errors per platform are returned so you can fix and retry.',
    inputSchema: {
      account_ids: z.array(z.number().int()).min(1).describe('Account ids from list_accounts'),
      caption: z.string().default('').describe('Caption / description text'),
      title: z.string().optional().describe('YouTube video title (required for YouTube, max 100 chars)'),
      link: z.string().optional().describe('Optional link (Facebook only)'),
      media_ids: z.array(z.number().int()).default([]).describe('Media ids in display order'),
      when: z.enum(['draft', 'schedule', 'now']).describe('draft, schedule or now'),
      scheduled_at: z.string().optional().describe('ISO 8601 date-time with offset, e.g. 2026-12-08T18:00:00+04:00 (required for schedule)'),
      instagram_type: z.enum(['feed', 'story']).optional().describe('Instagram format: feed (post/reel/carousel) or story'),
      youtube_privacy: z.enum(['public', 'unlisted', 'private']).optional(),
      youtube_tags: z.string().optional().describe('Comma-separated tags'),
      youtube_category_id: z.string().optional().describe('YouTube category id, e.g. 27 Education, 22 People & Blogs'),
      made_for_kids: z.boolean().optional().describe('Mark the YouTube video as made for kids'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async (a) => {
    let ts = null;
    if (a.when === 'schedule') {
      ts = Date.parse(a.scheduled_at || '');
      if (Number.isNaN(ts)) return fail('scheduled_at must be an ISO 8601 date-time, e.g. 2026-12-08T18:00:00+04:00');
    }
    try {
      const p = helpers.persistPost({
        account_ids: a.account_ids, caption: a.caption, title: a.title || '', link: a.link || '',
        media_ids: a.media_ids, mode: a.when, scheduled_at: ts,
        options: {
          instagram: { type: a.instagram_type || 'feed' },
          youtube: { privacy: a.youtube_privacy || 'public', tags: a.youtube_tags || '', categoryId: a.youtube_category_id || '22', madeForKids: !!a.made_for_kids },
        },
      }, null);
      return ok({ message: a.when === 'now' ? 'Publishing started — check get_post in a minute for results.' : a.when === 'schedule' ? 'Scheduled.' : 'Draft saved.', post: postSummary(p) });
    } catch (e) {
      return fail(e.message);
    }
  });

  server.registerTool('list_posts', {
    title: 'List posts',
    description: 'List posts by status: upcoming (scheduled/publishing), published, failed, drafts, or all recent.',
    inputSchema: {
      status: z.enum(['upcoming', 'published', 'failed', 'drafts', 'all']).default('upcoming'),
      limit: z.number().int().min(1).max(100).optional(),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ status, limit }) => {
    const where = {
      upcoming: "status IN ('scheduled','publishing') ORDER BY scheduled_at ASC",
      published: "status IN ('published','partial') ORDER BY scheduled_at DESC",
      failed: "status IN ('failed','partial') ORDER BY scheduled_at DESC",
      drafts: "status='draft' ORDER BY updated_at DESC",
      all: '1=1 ORDER BY updated_at DESC',
    }[status];
    const rows = db.prepare(`SELECT * FROM posts WHERE ${where} LIMIT ?`).all(limit || 20);
    return ok(rows.map((r) => postSummary(helpers.postWithTargets(r))));
  });

  server.registerTool('get_post', {
    title: 'Get post details',
    description: 'Get one post with per-account publish status, links and errors.',
    inputSchema: { id: z.number().int() },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ id }) => {
    const p = db.prepare('SELECT * FROM posts WHERE id=?').get(id);
    return p ? ok(postSummary(helpers.postWithTargets(p))) : fail('No post with that id.');
  });

  server.registerTool('retry_post', {
    title: 'Retry failed targets',
    description: 'Retry publishing a post to the accounts where it failed.',
    inputSchema: { id: z.number().int() },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async ({ id }) => {
    const n = db.prepare("UPDATE post_targets SET status='pending', attempts=0, error=NULL, next_attempt_at=NULL WHERE post_id=? AND status='failed'").run(id).changes;
    if (!n) return fail('Nothing to retry for that post.');
    db.prepare("UPDATE posts SET status='publishing', updated_at=? WHERE id=?").run(Date.now(), id);
    setImmediate(scheduler.tick);
    return ok(`Retrying ${n} target(s).`);
  });

  server.registerTool('delete_post', {
    title: 'Delete a post from SocialHub',
    description: 'Delete a draft or scheduled post from SocialHub (cancels it). Already-published posts stay live on the platforms.',
    inputSchema: { id: z.number().int() },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  }, async ({ id }) => {
    const n = db.prepare('DELETE FROM posts WHERE id=?').run(id).changes;
    return n ? ok('Deleted.') : fail('No post with that id.');
  });

  server.registerTool('get_analytics', {
    title: 'Get analytics',
    description: 'Followers per account, totals (likes, comments, shares, views, reach), top posts and best posting times (Asia/Dubai, weekday×hour average engagement).',
    inputSchema: {
      days: z.number().int().min(1).max(365).optional().describe('Period length, default 30'),
      platform: z.enum(['facebook', 'instagram', 'youtube']).optional(),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ days, platform }) => {
    const d = helpers.computeAnalytics(days, platform);
    d.accounts = d.accounts.map(({ series, avatar, ...rest }) => rest);
    const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    d.best_times = d.best_times.flatMap((row, wd) => row.map((v, h) => (v == null ? null : { day: names[wd], hour: h, avg_engagement: v }))).filter(Boolean)
      .sort((a, b) => b.avg_engagement - a.avg_engagement).slice(0, 10);
    d.top_posts = d.top_posts.map((p) => ({ ...p, published_at: fmt(p.published_at) }));
    return ok(d);
  });

  server.registerTool('refresh_analytics', {
    title: 'Refresh analytics now',
    description: 'Fetch the latest follower and post stats from the platforms (normally runs every 6 hours).',
    inputSchema: {},
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async () => { await scheduler.captureAnalytics(); return ok('Analytics refreshed.'); });

  server.registerTool('save_khutbah', {
    title: 'Save a Friday khutbah text',
    description: 'Save the khutbah text shown under "Khutbah text" in the Live Translator page (the parts are visible only to the logged-in owner, the summary to everyone). ' +
      'Replaces the text for that date, or adds parts to the end when append is true, so a long text can be sent in pieces.',
    inputSchema: {
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('Friday date, YYYY-MM-DD'),
      title_en: z.string().max(300).default(''),
      title_ml: z.string().max(300).default(''),
      source: z.string().max(500).default('').describe('Where the text comes from'),
      parts: z.array(z.object({ ar: z.string().default(''), en: z.string().default(''), ml: z.string().default('') })).max(200).default([]),
      summary: z.preprocess(fromJson, z.array(z.object({ en: z.string().max(600), ml: z.string().max(900) })).max(12).optional())
        .describe('Main points in your own words, shown publicly. Never copy the official text here. With append and no parts, only the summary changes.'),
      append: z.boolean().default(false),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, async (a) => { try { return ok(khutbah.save(a)); } catch (e) { return fail(e.message); } });

  return server;
}

// ---------- express mount ----------
function mount(app, express) {
  app.all('/mcp/:token', express.json({ limit: '4mb' }), async (req, res) => {
    if (!tokenOk(req.params.token)) return res.status(404).json({ error: 'Not found' });
    if (req.method !== 'POST') {
      return res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
    }
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined }); // stateless
    res.on('close', () => { transport.close(); server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error('[mcp]', e);
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
    }
  });
}

module.exports = { mount, getToken, regenerateToken, connectorUrl };
