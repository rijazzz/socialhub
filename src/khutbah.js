// Friday khutbah texts for the Live Translator page. Saved through the Claude connector, read by the logged-in owner.
const db = require('./db');

db.exec('CREATE TABLE IF NOT EXISTS khutbahs (date TEXT PRIMARY KEY, data TEXT NOT NULL)');

const read = (date) => {
  const row = db.prepare('SELECT data FROM khutbahs WHERE date=?').get(date);
  return row ? JSON.parse(row.data) : null;
};

function save({ date, title_en, title_ml, source, parts, append }) {
  let doc = { date, title_en, title_ml, source, parts };
  if (append) {
    const old = read(date);
    if (!old) throw new Error('Nothing saved for that date yet. Send the first piece without append.');
    doc = { ...old, parts: [...old.parts, ...parts] };
  }
  db.prepare('INSERT INTO khutbahs (date, data) VALUES (?, ?) ON CONFLICT(date) DO UPDATE SET data=excluded.data').run(date, JSON.stringify(doc));
  return { date, title: doc.title_en, parts: doc.parts.length };
}

function latest() {
  const row = db.prepare('SELECT data FROM khutbahs ORDER BY date DESC LIMIT 1').get();
  return row ? JSON.parse(row.data) : null;
}

module.exports = { save, latest };
