const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');

fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(config.uploadDir, { recursive: true });

const db = new Database(path.join(config.dataDir, 'socialhub.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL CHECK (platform IN ('facebook','instagram','youtube')),
  external_id TEXT NOT NULL,
  name TEXT,
  username TEXT,
  avatar TEXT,
  access_token TEXT,           -- encrypted
  refresh_token TEXT,          -- encrypted (YouTube)
  token_expires_at INTEGER,    -- epoch ms, null = long-lived
  parent_external_id TEXT,     -- IG: the linked Facebook Page id
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()*1000),
  UNIQUE(platform, external_id)
);

CREATE TABLE IF NOT EXISTS media (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  original_name TEXT,
  mime TEXT NOT NULL,
  size INTEGER,
  kind TEXT NOT NULL CHECK (kind IN ('image','video')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()*1000)
);

CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  caption TEXT DEFAULT '',
  title TEXT DEFAULT '',          -- YouTube title
  link TEXT DEFAULT '',           -- Facebook link post
  media_ids TEXT DEFAULT '[]',    -- JSON array of media.id in order
  options TEXT DEFAULT '{}',      -- JSON: { youtube: { privacy, tags, categoryId }, instagram: { type } }
  scheduled_at INTEGER,           -- epoch ms; null = draft
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','scheduled','publishing','published','partial','failed')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()*1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()*1000)
);

CREATE TABLE IF NOT EXISTS post_targets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','publishing','published','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  remote_id TEXT,
  permalink TEXT,
  error TEXT,
  published_at INTEGER,
  UNIQUE(post_id, account_id)
);

CREATE TABLE IF NOT EXISTS account_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  captured_at INTEGER NOT NULL,
  followers INTEGER,
  posts_count INTEGER,
  views INTEGER,
  extra TEXT DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS post_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_id INTEGER NOT NULL REFERENCES post_targets(id) ON DELETE CASCADE,
  captured_at INTEGER NOT NULL,
  likes INTEGER DEFAULT 0,
  comments INTEGER DEFAULT 0,
  shares INTEGER DEFAULT 0,
  views INTEGER DEFAULT 0,
  reach INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_posts_sched ON posts(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_targets_status ON post_targets(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_acc_metrics ON account_metrics(account_id, captured_at);
CREATE INDEX IF NOT EXISTS idx_post_metrics ON post_metrics(target_id, captured_at);
`);

module.exports = db;
