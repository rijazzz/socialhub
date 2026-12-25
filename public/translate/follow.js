// Finds which part of the official khutbah the imam is reading, from the Arabic words heard.
(function (root) {
const words = (s) => s.normalize('NFC').replace(/[\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').match(/[\u0621-\u064a]+/g) || [];
const WINDOW = 14, NEAR = 90; // words
function follower(parts) {
  const text = [], partOf = [], pairs = new Map();
  parts.forEach((p, i) => { for (const w of words(p)) { text.push(w); partOf.push(i); } });
  for (let i = 0; i + 1 < text.length; i++) { const k = `${text[i]} ${text[i + 1]}`; if (!pairs.has(k)) pairs.set(k, []); pairs.get(k).push(i); }
  let at = -1, seen = '', count = 0, matchedAt = 0;
  return {
    // Returns { part, lost }: part is -1 until the first sure match, lost is true once many words matched nothing.
    hear(chunk) {
      const before = words(seen).length; seen = (seen + chunk).slice(-400);
      const all = words(seen), h = all.slice(-WINDOW); count += Math.max(0, words(chunk).length || all.length - before);
      const votes = new Map();
      for (let i = 0; i + 1 < h.length; i++) for (const pos of pairs.get(`${h[i]} ${h[i + 1]}`) || []) {
        const start = pos - i, v = votes.get(start) || { n: 0, end: 0 }; v.n++; v.end = Math.max(v.end, pos + 1); votes.set(start, v);
      }
      let best = null;
      for (const [start, v] of votes) {
        let n = v.n, end = v.end; // a missed or extra word shifts the place a little
        for (const d of [-2, -1, 1, 2]) { const o = votes.get(start + d); if (o) { n += o.n; end = Math.max(end, o.end); } }
        const near = at >= 0 && end >= at - 5 && end <= at + NEAR;
        if (n < (near ? 3 : 6)) continue;
        const score = n + (near ? 4 : 0) - Math.abs(end - at) / 1000;
        if (!best || score > best.score) best = { score, end };
      }
      if (best) { at = best.end; matchedAt = count; }
      return { part: at < 0 ? -1 : partOf[at], lost: at >= 0 && count - matchedAt > 30 };
    },
  };
}
if (typeof module === 'object') module.exports = { follower, words }; else root.khutbahFollower = follower;
})(this);
