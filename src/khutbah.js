// Friday khutbah for the Live Translator page, saved through the Claude connector.
// The full official text is only for the logged-in owner (Awqaf does not allow republishing). The own-words summary is public.
const db = require('./db');

db.exec('CREATE TABLE IF NOT EXISTS khutbahs (date TEXT PRIMARY KEY, data TEXT NOT NULL)');

const read = (date) => {
  const row = db.prepare('SELECT data FROM khutbahs WHERE date=?').get(date);
  return row ? JSON.parse(row.data) : null;
};

function save({ date, title_en, title_ml, source, parts = [], summary, append }) {
  let doc = { date, title_en, title_ml, source, parts, summary: summary || [] };
  if (!append && !parts.length) throw new Error('Send parts, or use append to add only a summary to a saved date.');
  if (append) {
    const old = read(date);
    if (!old) throw new Error('Nothing saved for that date yet. Send the first piece without append.');
    doc = { ...old, parts: [...old.parts, ...parts], summary: summary || old.summary || [] };
  }
  db.prepare('INSERT INTO khutbahs (date, data) VALUES (?, ?) ON CONFLICT(date) DO UPDATE SET data=excluded.data').run(date, JSON.stringify(doc));
  return { date, title: doc.title_en, parts: doc.parts.length, summary: doc.summary.length };
}

function latest() {
  const row = db.prepare('SELECT data FROM khutbahs ORDER BY date DESC LIMIT 1').get();
  return row ? JSON.parse(row.data) : null;
}

// What anyone may see: never the official text.
function publicSummary() {
  const doc = latest();
  if (!doc?.summary?.length) return null;
  return { date: doc.date, title_en: doc.title_en, title_ml: doc.title_ml, summary: doc.summary };
}

module.exports = { save, latest, publicSummary };
