// Key/value settings entered from the dashboard. Secrets are stored encrypted.
const db = require('./db');
const { encrypt, decrypt } = require('./crypto');

db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)');

const SECRET = new Set(['meta_app_secret', 'google_client_secret']);

function get(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  if (!row) return null;
  return SECRET.has(key) ? decrypt(row.value) : row.value;
}

function set(key, value) {
  if (value === null || value === undefined || value === '') {
    db.prepare('DELETE FROM settings WHERE key=?').run(key);
    return;
  }
  const v = SECRET.has(key) ? encrypt(value) : String(value);
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, v);
}

module.exports = { get, set };
