const express = require('express');
const crypto = require('crypto');
const cookieSession = require('cookie-session');
const config = require('./config');
require('./db');
const settings = require('./settings');
const { hashPassword, verifyPassword } = require('./crypto');
const api = require('./api');
const meta = require('./auth/meta');
const google = require('./auth/google');
const scheduler = require('./scheduler');
const khutbah = require('./khutbah');

const app = express();
app.set('trust proxy', 1);

app.use(cookieSession({
  name: 'sh_session',
  keys: [config.sessionSecret],
  maxAge: 30 * 864e5,
  sameSite: 'lax',
  secure: config.publicUrl.startsWith('https://'),
  httpOnly: true,
}));

// Media must stay public: Instagram/Facebook servers download it from here.
app.use('/media', express.static(config.uploadDir, { maxAge: '7d', fallthrough: false }));

app.get('/healthz', (req, res) => res.json({ ok: true }));

// Claude connector — authenticated by the secret token in its URL, not by the login cookie.
const mcp = require('./mcp');
mcp.mount(app, express);

// ---------- first-run password setup & login ----------
const needsSetup = () => !config.envAdminPassword && !settings.get('admin_password_hash');
const safeEqual = (a, b) => crypto.timingSafeEqual(
  crypto.createHash('sha256').update(String(a)).digest(),
  crypto.createHash('sha256').update(String(b)).digest()
);
const checkPassword = (pw) => (config.envAdminPassword ? safeEqual(pw, config.envAdminPassword) : verifyPassword(pw, settings.get('admin_password_hash')));

app.get('/setup.html', (req, res) => (needsSetup() ? res.sendFile(`${config.publicDir}/setup.html`) : res.redirect('/login.html')));
app.post('/setup', express.urlencoded({ extended: false }), (req, res) => {
  if (!needsSetup()) return res.redirect('/login.html');
  const { password, confirm } = req.body;
  if (!password || password.length < 8 || password !== confirm) return res.redirect('/setup.html?e=1');
  settings.set('admin_password_hash', hashPassword(password));
  req.session.auth = true;
  res.redirect('/#settings');
});

app.post('/login', express.urlencoded({ extended: false }), express.json(), (req, res) => {
  if (checkPassword(req.body.password || '')) {
    req.session.auth = true;
    return req.is('json') ? res.json({ ok: true }) : res.redirect('/');
  }
  return req.is('json') ? res.status(401).json({ error: 'Wrong password' }) : res.redirect('/login.html?e=1');
});
app.post('/logout', (req, res) => { req.session = null; res.json({ ok: true }); });

app.get('/login.html', (req, res) => (needsSetup() ? res.redirect('/setup.html') : res.sendFile(`${config.publicDir}/login.html`)));
app.get('/styles.css', (req, res) => res.sendFile(`${config.publicDir}/styles.css`));
// Public privacy policy (required by Google and Meta for published OAuth apps)
app.get(['/privacy', '/privacy.html'], (req, res) => res.sendFile(`${config.publicDir}/privacy.html`));
// Home-screen app files must load before login
app.get('/manifest.webmanifest', (req, res) => res.type('application/manifest+json').sendFile(`${config.publicDir}/manifest.webmanifest`));
app.get('/sw.js', (req, res) => res.type('application/javascript').sendFile(`${config.publicDir}/sw.js`));
app.use('/icons', express.static(`${config.publicDir}/icons`, { maxAge: '7d' }));
app.get(['/apple-touch-icon.png', '/apple-touch-icon-precomposed.png'], (req, res) => res.sendFile(`${config.publicDir}/icons/apple-touch-icon.png`));

// Live Translator is public so it can be shared: static files only, each visitor uses their own Google key.
app.get('/translate/khutbah.json', (req, res) => res.set('Cache-Control', 'no-store').json(khutbah.publicSummary()));
app.use('/translate', express.static(`${config.publicDir}/translate`));

// Everything below requires login
app.use((req, res, next) => {
  if (req.session?.auth) return next();
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Not logged in' });
  return res.redirect(needsSetup() ? '/setup.html' : '/login.html');
});

app.post('/api/password', express.json(), (req, res) => {
  const { current, password } = req.body || {};
  if (config.envAdminPassword) return res.status(400).json({ error: 'Password is set in .env on the server.' });
  if (!checkPassword(current || '')) return res.status(400).json({ error: 'Current password is wrong.' });
  if (!password || password.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  settings.set('admin_password_hash', hashPassword(password));
  res.json({ ok: true });
});

// Claude connector link (shown only to the logged-in owner)
app.get('/api/connector', (req, res) => res.json({ url: mcp.connectorUrl() }));
app.post('/api/connector/regenerate', (req, res) => res.json({ url: (mcp.regenerateToken(), mcp.connectorUrl()) }));

// ---------- OAuth ----------
const done = (res, added, err) => {
  const q = err ? `error=${encodeURIComponent(err)}` : `connected=${encodeURIComponent(added.join(', ') || 'nothing new')}`;
  res.redirect(`/#accounts?${q}`);
};
app.get('/auth/meta', (req, res) => {
  if (!meta.configured()) return done(res, [], 'Add your Meta App ID and App Secret under Settings first.');
  res.redirect(meta.authUrl(req));
});
app.get('/auth/meta/callback', async (req, res) => {
  try { done(res, await meta.handleCallback(req)); } catch (e) { done(res, [], e.message); }
});
app.get('/auth/google', (req, res) => {
  if (!google.configured()) return done(res, [], 'Add your Google Client ID and Client Secret under Settings first.');
  res.redirect(google.authUrl(req));
});
app.get('/auth/google/callback', async (req, res) => {
  try { done(res, await google.handleCallback(req)); } catch (e) { done(res, [], e.message); }
});

// Khutbah text for the Live Translator page (owner only)
app.get('/api/khutbah', (req, res) => res.set('Cache-Control', 'no-store').json(khutbah.latest()));

app.use('/api', api);
app.use(express.static(config.publicDir));

app.listen(config.port, () => {
  console.log(`SocialHub running on http://localhost:${config.port}  (public: ${config.publicUrl})`);
  scheduler.start();
});
