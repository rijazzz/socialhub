// Google OAuth for YouTube channels, with automatic access-token refresh.
const crypto = require('crypto');
const config = require('../config');
const db = require('../db');
const { encrypt, decrypt } = require('../crypto');
const { get, post } = require('../http');

const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
].join(' ');

const redirectUri = () => `${config.publicUrl}/auth/google/callback`;

function authUrl(req) {
  const state = crypto.randomBytes(16).toString('hex');
  req.session.googleState = state;
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.searchParams.set('client_id', config.google.clientId);
  u.searchParams.set('redirect_uri', redirectUri());
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', SCOPES);
  u.searchParams.set('access_type', 'offline');
  u.searchParams.set('prompt', 'consent'); // always return a refresh_token
  u.searchParams.set('include_granted_scopes', 'true');
  u.searchParams.set('state', state);
  return u.toString();
}

async function handleCallback(req) {
  const { code, state, error } = req.query;
  if (error) throw new Error(error);
  if (!state || state !== req.session.googleState) throw new Error('Invalid OAuth state – please try connecting again.');
  req.session.googleState = null;

  const tok = await post('https://oauth2.googleapis.com/token', {
    code,
    client_id: config.google.clientId,
    client_secret: config.google.clientSecret,
    redirect_uri: redirectUri(),
    grant_type: 'authorization_code',
  });

  const ch = await get('https://www.googleapis.com/youtube/v3/channels', { part: 'snippet', mine: 'true' }, {
    headers: { Authorization: `Bearer ${tok.access_token}` },
  });
  const added = [];
  for (const c of ch.items || []) {
    const existing = db.prepare("SELECT refresh_token FROM accounts WHERE platform='youtube' AND external_id=?").get(c.id);
    db.prepare(`
      INSERT INTO accounts (platform, external_id, name, username, avatar, access_token, refresh_token, token_expires_at, active)
      VALUES ('youtube', @id, @name, @username, @avatar, @at, @rt, @exp, 1)
      ON CONFLICT(platform, external_id) DO UPDATE SET
        name=excluded.name, username=excluded.username, avatar=excluded.avatar,
        access_token=excluded.access_token, refresh_token=excluded.refresh_token,
        token_expires_at=excluded.token_expires_at, active=1
    `).run({
      id: c.id,
      name: c.snippet.title,
      username: c.snippet.customUrl || null,
      avatar: c.snippet.thumbnails?.default?.url || null,
      at: encrypt(tok.access_token),
      rt: tok.refresh_token ? encrypt(tok.refresh_token) : existing?.refresh_token || null,
      exp: Date.now() + (tok.expires_in - 60) * 1000,
    });
    added.push(`YouTube: ${c.snippet.title}`);
  }
  if (!added.length) throw new Error('No YouTube channel found on this Google account.');
  return added;
}

// Returns a valid access token for a YouTube account row, refreshing if needed.
async function getAccessToken(account) {
  if (account.token_expires_at && account.token_expires_at > Date.now()) return decrypt(account.access_token);
  const rt = decrypt(account.refresh_token);
  if (!rt) throw new Error('YouTube refresh token missing – reconnect the channel.');
  const tok = await post('https://oauth2.googleapis.com/token', {
    client_id: config.google.clientId,
    client_secret: config.google.clientSecret,
    refresh_token: rt,
    grant_type: 'refresh_token',
  });
  const exp = Date.now() + (tok.expires_in - 60) * 1000;
  db.prepare('UPDATE accounts SET access_token=?, token_expires_at=? WHERE id=?').run(encrypt(tok.access_token), exp, account.id);
  account.access_token = encrypt(tok.access_token);
  account.token_expires_at = exp;
  return tok.access_token;
}

module.exports = { authUrl, handleCallback, getAccessToken, configured: () => !!(config.google.clientId && config.google.clientSecret) };
