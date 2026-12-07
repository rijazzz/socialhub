const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const db = require('./db');
const config = require('./config');
const platforms = require('./platforms');
const scheduler = require('./scheduler');
const meta = require('./auth/meta');
const google = require('./auth/google');

const router = express.Router();
router.use(express.json({ limit: '1mb' }));

// ---------- helpers ----------
const json = (v, d) => { try { return JSON.parse(v); } catch { return d; } };
const publicAccount = (a) => ({
  id: a.id, platform: a.platform, external_id: a.external_id, name: a.name, username: a.username,
  avatar: a.avatar, active: !!a.active, parent_external_id: a.parent_external_id, created_at: a.created_at,
});
const mediaRow = (m) => ({ ...m, url: `/media/${encodeURIComponent(m.filename)}` });

function postWithTargets(p) {
  const targets = db.prepare(`
    SELECT t.*, a.platform, a.name AS account_name, a.username, a.avatar
    FROM post_targets t JOIN accounts a ON a.id=t.account_id WHERE t.post_id=?
  `).all(p.id);
  const media = scheduler.loadPostMedia(p).map(mediaRow);
  return { ...p, media_ids: json(p.media_ids, []), options: json(p.options, {}), targets, media };
}

function validateFor(body, accountIds) {
  const ids = (body.media_ids || []).map(Number);
  const media = ids.length
    ? db.prepare(`SELECT * FROM media WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids)
    : [];
  const ordered = ids.map((id) => media.find((m) => m.id === id)).filter(Boolean);
  const post = { caption: body.caption || '', title: body.title || '', link: body.link || '', options: body.options || {} };
  const errors = [];
  const accounts = accountIds.length
    ? db.prepare(`SELECT * FROM accounts WHERE id IN (${accountIds.map(() => '?').join(',')})`).all(...accountIds)
    : [];
  for (const a of accounts) for (const e of platforms[a.platform].validate(post, ordered)) errors.push(`${a.name}: ${e}`);
  return [...new Set(errors)];
}

// ---------- status ----------
router.get('/status', (req, res) => {
  res.json({
    meta: meta.configured(),
    google: google.configured(),
    publicUrl: config.publicUrl,
    tz: process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
});

// ---------- app keys (entered by the owner in Settings) ----------
const settings = require('./settings');
router.get('/settings', (req, res) => {
  res.json({
    publicUrl: config.publicUrl,
    meta_redirect: `${config.publicUrl}/auth/meta/callback`,
    google_redirect: `${config.publicUrl}/auth/google/callback`,
    meta_app_id: config.meta.appId,
    meta_app_secret_set: !!config.meta.appSecret,
    meta_config_id: settings.get('meta_config_id') || '',
    google_client_id: config.google.clientId,
    google_client_secret_set: !!config.google.clientSecret,
  });
});
router.put('/settings', (req, res) => {
  const b = req.body || {};
  for (const k of ['meta_app_id', 'meta_config_id', 'google_client_id']) if (k in b) settings.set(k, String(b[k] || '').trim());
  // Secrets: only overwrite when a new value is typed
  for (const k of ['meta_app_secret', 'google_client_secret']) if (b[k]) settings.set(k, String(b[k]).trim());
  res.json({ ok: true });
});

// ---------- accounts ----------
router.get('/accounts', (req, res) => {
  res.json(db.prepare('SELECT * FROM accounts ORDER BY platform, name').all().map(publicAccount));
});
router.patch('/accounts/:id', (req, res) => {
  db.prepare('UPDATE accounts SET active=? WHERE id=?').run(req.body.active ? 1 : 0, req.params.id);
  res.json({ ok: true });
});
router.delete('/accounts/:id', (req, res) => {
  db.prepare('DELETE FROM accounts WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

// ---------- media ----------
const upload = multer({
  storage: multer.diskStorage({
    destination: config.uploadDir,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(12).toString('hex') + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: 2 * 1024 ** 3 },
  fileFilter: (req, file, cb) => cb(null, /^(image|video)\//.test(file.mimetype)),
});

router.post('/media', upload.array('files', 10), (req, res) => {
  const ins = db.prepare('INSERT INTO media (filename, original_name, mime, size, kind) VALUES (?,?,?,?,?)');
  const out = (req.files || []).map((f) => {
    const kind = f.mimetype.startsWith('video/') ? 'video' : 'image';
    const r = ins.run(f.filename, f.originalname, f.mimetype, f.size, kind);
    return mediaRow(db.prepare('SELECT * FROM media WHERE id=?').get(r.lastInsertRowid));
  });
  res.json(out);
});
router.get('/media', (req, res) => {
  res.json(db.prepare('SELECT * FROM media ORDER BY created_at DESC LIMIT 200').all().map(mediaRow));
});
router.delete('/media/:id', (req, res) => {
  const m = db.prepare('SELECT * FROM media WHERE id=?').get(req.params.id);
  if (m) {
    fs.rm(path.join(config.uploadDir, m.filename), { force: true }, () => {});
    db.prepare('DELETE FROM media WHERE id=?').run(m.id);
  }
  res.json({ ok: true });
});

// ---------- posts ----------
router.get('/posts', (req, res) => {
  const from = Number(req.query.from) || 0;
  const to = Number(req.query.to) || 8.64e15;
  const rows = req.query.drafts
    ? db.prepare("SELECT * FROM posts WHERE status='draft' ORDER BY updated_at DESC").all()
    : db.prepare('SELECT * FROM posts WHERE scheduled_at BETWEEN ? AND ? ORDER BY scheduled_at').all(from, to);
  res.json(rows.map(postWithTargets));
});

router.get('/posts/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM posts WHERE id=?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  res.json(postWithTargets(p));
});

router.post('/validate', (req, res) => {
  res.json({ errors: validateFor(req.body, (req.body.account_ids || []).map(Number)) });
});

const httpErr = (msg, http, extra = {}) => Object.assign(new Error(msg), { http, ...extra });

// Shared by the REST API and the Claude connector (mcp.js). Throws errors with .http on bad input.
function persistPost(b, existingId) {
  const accountIds = [...new Set((b.account_ids || []).map(Number))];
  const mode = b.mode || 'draft'; // draft | schedule | now
  if (mode !== 'draft') {
    if (!accountIds.length) throw httpErr('Choose at least one account.', 400);
    const errors = validateFor(b, accountIds);
    if (errors.length) throw httpErr(errors.join('\n'), 400, { errors });
  }
  let scheduledAt = b.scheduled_at ? Number(b.scheduled_at) : null;
  if (mode === 'now') scheduledAt = Date.now();
  if (mode === 'schedule' && (!scheduledAt || scheduledAt < Date.now() - 60000)) {
    throw httpErr('Pick a time in the future.', 400);
  }
  const status = mode === 'draft' ? 'draft' : 'scheduled';
  const fields = {
    caption: b.caption || '', title: b.title || '', link: b.link || '',
    media_ids: JSON.stringify((b.media_ids || []).map(Number)),
    options: JSON.stringify(b.options || {}),
    scheduled_at: scheduledAt, status, updated_at: Date.now(),
  };

  const tx = db.transaction(() => {
    let id = existingId;
    if (id) {
      const cur = db.prepare('SELECT status FROM posts WHERE id=?').get(id);
      if (!cur) throw Object.assign(new Error('Not found'), { http: 404 });
      if (['publishing', 'published', 'partial'].includes(cur.status)) throw Object.assign(new Error('This post has already gone out and can no longer be edited.'), { http: 409 });
      db.prepare(`UPDATE posts SET caption=@caption, title=@title, link=@link, media_ids=@media_ids, options=@options,
        scheduled_at=@scheduled_at, status=@status, updated_at=@updated_at WHERE id=${Number(id)}`).run(fields);
      db.prepare('DELETE FROM post_targets WHERE post_id=?').run(id);
    } else {
      id = db.prepare(`INSERT INTO posts (caption,title,link,media_ids,options,scheduled_at,status,updated_at)
        VALUES (@caption,@title,@link,@media_ids,@options,@scheduled_at,@status,@updated_at)`).run(fields).lastInsertRowid;
    }
    const ins = db.prepare('INSERT INTO post_targets (post_id, account_id) VALUES (?,?)');
    for (const a of accountIds) ins.run(id, a);
    return id;
  });

  const id = tx();
  if (mode === 'now') setImmediate(scheduler.tick);
  return postWithTargets(db.prepare('SELECT * FROM posts WHERE id=?').get(id));
}

function savePost(req, res, existingId) {
  try {
    res.json(persistPost(req.body, existingId));
  } catch (e) {
    res.status(e.http || 500).json({ error: e.message, errors: e.errors });
  }
}

router.post('/posts', (req, res) => savePost(req, res, null));
router.put('/posts/:id', (req, res) => savePost(req, res, Number(req.params.id)));

router.delete('/posts/:id', (req, res) => {
  db.prepare('DELETE FROM posts WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

router.post('/posts/:id/retry', (req, res) => {
  const id = Number(req.params.id);
  db.prepare("UPDATE post_targets SET status='pending', attempts=0, error=NULL, next_attempt_at=NULL WHERE post_id=? AND status='failed'").run(id);
  db.prepare("UPDATE posts SET status='publishing', updated_at=? WHERE id=?").run(Date.now(), id);
  setImmediate(scheduler.tick);
  res.json({ ok: true });
});

router.post('/posts/:id/duplicate', (req, res) => {
  const p = db.prepare('SELECT * FROM posts WHERE id=?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  const id = db.prepare(`INSERT INTO posts (caption,title,link,media_ids,options,scheduled_at,status) VALUES (?,?,?,?,?,NULL,'draft')`)
    .run(p.caption, p.title, p.link, p.media_ids, p.options).lastInsertRowid;
  const ins = db.prepare('INSERT INTO post_targets (post_id, account_id) VALUES (?,?)');
  for (const t of db.prepare('SELECT account_id FROM post_targets WHERE post_id=?').all(p.id)) ins.run(id, t.account_id);
  res.json(postWithTargets(db.prepare('SELECT * FROM posts WHERE id=?').get(id)));
});

// ---------- analytics ----------
const tz = () => process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
function weekdayHour(ms) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz(), weekday: 'short', hour: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(ms));
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.find((p) => p.type === 'weekday').value);
  return [wd, Number(parts.find((p) => p.type === 'hour').value)];
}

function computeAnalytics(daysIn, platformIn) {
  const days = Math.min(Number(daysIn) || 30, 365);
  const since = Date.now() - days * 864e5;
  const platform = platformIn || null;
  const accounts = db.prepare(`SELECT * FROM accounts WHERE active=1 ${platform ? 'AND platform=?' : ''} ORDER BY platform, name`)
    .all(...(platform ? [platform] : []));

  const accountStats = accounts.map((a) => {
    const series = db.prepare('SELECT captured_at, followers, views FROM account_metrics WHERE account_id=? AND captured_at>=? ORDER BY captured_at').all(a.id, since);
    const latest = db.prepare('SELECT followers, posts_count, views FROM account_metrics WHERE account_id=? ORDER BY captured_at DESC LIMIT 1').get(a.id) || {};
    const first = series.find((s) => s.followers != null);
    return {
      ...publicAccount(a),
      followers: latest.followers ?? null,
      followers_change: first && latest.followers != null ? latest.followers - first.followers : null,
      views: latest.views ?? null,
      series: series.map((s) => [s.captured_at, s.followers]),
    };
  });

  const posts = db.prepare(`
    SELECT t.id AS target_id, t.permalink, t.published_at, p.caption, p.title, a.platform, a.name AS account_name, a.id AS account_id,
      m.likes, m.comments, m.shares, m.views, m.reach
    FROM post_targets t
    JOIN posts p ON p.id=t.post_id
    JOIN accounts a ON a.id=t.account_id
    LEFT JOIN post_metrics m ON m.id = (SELECT id FROM post_metrics WHERE target_id=t.id ORDER BY captured_at DESC LIMIT 1)
    WHERE t.status='published' AND t.published_at>=? ${platform ? 'AND a.platform=?' : ''}
    ORDER BY t.published_at DESC
  `).all(since, ...(platform ? [platform] : [])).map((r) => ({
    ...r, engagement: (r.likes || 0) + (r.comments || 0) + (r.shares || 0),
  }));

  const totals = posts.reduce((t, p) => {
    t.posts++; t.likes += p.likes || 0; t.comments += p.comments || 0; t.shares += p.shares || 0;
    t.views += p.views || 0; t.reach += p.reach || 0; return t;
  }, { posts: 0, likes: 0, comments: 0, shares: 0, views: 0, reach: 0 });

  // Best time to post: average engagement by weekday × hour of your own published posts
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ sum: 0, n: 0 })));
  for (const p of posts) {
    const [d, h] = weekdayHour(p.published_at);
    grid[d][h].sum += p.engagement; grid[d][h].n++;
  }
  const bestTimes = grid.map((row) => row.map((c) => (c.n ? Math.round(c.sum / c.n) : null)));

  return {
    days, accounts: accountStats, totals,
    top_posts: [...posts].sort((a, b) => b.engagement - a.engagement).slice(0, 10),
    best_times: bestTimes,
  };
}

router.get('/analytics', (req, res) => res.json(computeAnalytics(req.query.days, req.query.platform)));

router.post('/analytics/refresh', async (req, res) => {
  try {
    await scheduler.captureAnalytics();
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.use((err, req, res, next) => {
  console.error('[api]', err);
  res.status(err.status || 500).json({ error: err.message || 'Server error' });
});

module.exports = router;
module.exports.helpers = { persistPost, postWithTargets, computeAnalytics, publicAccount, mediaRow };
