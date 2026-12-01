// Background worker: publishes due posts every minute and snapshots analytics on a cron.
const cron = require('node-cron');
const db = require('./db');
const config = require('./config');
const platforms = require('./platforms');

let running = false;

function loadPostMedia(post) {
  const ids = JSON.parse(post.media_ids || '[]');
  if (!ids.length) return [];
  const rows = db.prepare(`SELECT * FROM media WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  return ids.map((id) => rows.find((r) => r.id === id)).filter(Boolean);
}

function hydratePost(row) {
  return { ...row, options: JSON.parse(row.options || '{}') };
}

function refreshPostStatus(postId) {
  const t = db.prepare('SELECT status FROM post_targets WHERE post_id=?').all(postId).map((r) => r.status);
  if (!t.length) return;
  let status = 'publishing';
  if (t.every((s) => s === 'published')) status = 'published';
  else if (t.every((s) => s === 'published' || s === 'failed')) status = t.some((s) => s === 'published') ? 'partial' : 'failed';
  db.prepare('UPDATE posts SET status=?, updated_at=? WHERE id=?').run(status, Date.now(), postId);
}

async function publishTarget(target) {
  const post = hydratePost(db.prepare('SELECT * FROM posts WHERE id=?').get(target.post_id));
  const account = db.prepare('SELECT * FROM accounts WHERE id=?').get(target.account_id);
  const media = loadPostMedia(post);
  const mod = platforms[account.platform];

  db.prepare("UPDATE post_targets SET status='publishing', attempts=attempts+1 WHERE id=?").run(target.id);
  try {
    const errs = mod.validate(post, media);
    if (errs.length) {
      const e = new Error(errs.join(' '));
      e.permanent = true;
      throw e;
    }
    const { remoteId, permalink } = await mod.publish(account, post, media);
    db.prepare("UPDATE post_targets SET status='published', remote_id=?, permalink=?, error=NULL, published_at=? WHERE id=?")
      .run(remoteId, permalink, Date.now(), target.id);
    console.log(`[publish] post ${post.id} → ${account.platform}/${account.name} OK (${remoteId})`);
  } catch (err) {
    const attempts = target.attempts + 1;
    const permanent = err.permanent || (err.status && err.status >= 400 && err.status < 500 && err.status !== 429);
    const giveUp = permanent || attempts >= config.maxAttempts;
    db.prepare('UPDATE post_targets SET status=?, error=?, next_attempt_at=? WHERE id=?').run(
      giveUp ? 'failed' : 'pending',
      String(err.message || err).slice(0, 1000),
      giveUp ? null : Date.now() + attempts * 5 * 60 * 1000,
      target.id
    );
    console.error(`[publish] post ${post.id} → ${account.platform}/${account.name} FAILED (attempt ${attempts}): ${err.message}`);
  }
  refreshPostStatus(post.id);
}

async function tick() {
  if (running) return;
  running = true;
  try {
    const now = Date.now();
    db.prepare("UPDATE posts SET status='publishing', updated_at=? WHERE status='scheduled' AND scheduled_at<=?").run(now, now);
    const due = db.prepare(`
      SELECT t.* FROM post_targets t JOIN posts p ON p.id=t.post_id
      WHERE p.status='publishing' AND t.status='pending' AND (t.next_attempt_at IS NULL OR t.next_attempt_at<=?)
      ORDER BY p.scheduled_at
    `).all(now);
    for (const t of due) await publishTarget(t);
  } catch (e) {
    console.error('[scheduler]', e);
  } finally {
    running = false;
  }
}

async function captureAnalytics() {
  const now = Date.now();
  const accounts = db.prepare('SELECT * FROM accounts WHERE active=1').all();
  for (const a of accounts) {
    try {
      const m = await platforms[a.platform].fetchAccountMetrics(a);
      db.prepare('INSERT INTO account_metrics (account_id, captured_at, followers, posts_count, views) VALUES (?,?,?,?,?)')
        .run(a.id, now, m.followers, m.posts_count, m.views);
    } catch (e) {
      console.error(`[analytics] account ${a.platform}/${a.name}: ${e.message}`);
    }
  }
  const targets = db.prepare(`
    SELECT t.*, a.platform FROM post_targets t JOIN accounts a ON a.id=t.account_id
    WHERE t.status='published' AND t.remote_id IS NOT NULL AND t.published_at > ?
  `).all(now - 30 * 864e5);
  for (const t of targets) {
    try {
      const account = db.prepare('SELECT * FROM accounts WHERE id=?').get(t.account_id);
      const m = await platforms[t.platform].fetchPostMetrics(account, t.remote_id);
      db.prepare('INSERT INTO post_metrics (target_id, captured_at, likes, comments, shares, views, reach) VALUES (?,?,?,?,?,?,?)')
        .run(t.id, now, m.likes, m.comments, m.shares, m.views, m.reach);
    } catch (e) {
      console.error(`[analytics] post target ${t.id}: ${e.message}`);
    }
  }
  console.log(`[analytics] captured ${accounts.length} accounts, ${targets.length} posts`);
}

function start() {
  // Recover anything interrupted by a crash/restart
  db.prepare("UPDATE post_targets SET status='pending' WHERE status='publishing'").run();
  cron.schedule('* * * * *', tick);
  cron.schedule(config.analyticsCron, () => captureAnalytics().catch(console.error));
  setTimeout(tick, 2000);
  console.log('[scheduler] started');
}

module.exports = { start, tick, captureAnalytics, loadPostMedia, refreshPostStatus };
