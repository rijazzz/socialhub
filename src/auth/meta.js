// Facebook Login → long-lived user token → Page tokens (+ linked Instagram Business accounts).
const crypto = require('crypto');
const config = require('../config');
const db = require('../db');
const { encrypt } = require('../crypto');
const { get } = require('../http');

const SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'read_insights',
  'business_management',
  'instagram_basic',
  'instagram_content_publish',
  'instagram_manage_insights',
].join(',');

const redirectUri = () => `${config.publicUrl}/auth/meta/callback`;

function authUrl(req) {
  const state = crypto.randomBytes(16).toString('hex');
  req.session.metaState = state;
  const u = new URL(`https://www.facebook.com/${config.meta.version}/dialog/oauth`);
  u.searchParams.set('client_id', config.meta.appId);
  u.searchParams.set('redirect_uri', redirectUri());
  u.searchParams.set('state', state);
  const configId = require('../settings').get('meta_config_id') || process.env.META_CONFIG_ID;
  if (configId) u.searchParams.set('config_id', configId); // Facebook Login for Business
  else u.searchParams.set('scope', SCOPES);
  u.searchParams.set('response_type', 'code');
  return u.toString();
}

const upsert = db.prepare(`
  INSERT INTO accounts (platform, external_id, name, username, avatar, access_token, token_expires_at, parent_external_id, active)
  VALUES (@platform, @external_id, @name, @username, @avatar, @access_token, @token_expires_at, @parent_external_id, 1)
  ON CONFLICT(platform, external_id) DO UPDATE SET
    name=excluded.name, username=excluded.username, avatar=excluded.avatar,
    access_token=excluded.access_token, token_expires_at=excluded.token_expires_at,
    parent_external_id=excluded.parent_external_id, active=1
`);

async function handleCallback(req) {
  const { code, state, error_description } = req.query;
  if (error_description) throw new Error(error_description);
  if (!state || state !== req.session.metaState) throw new Error('Invalid OAuth state – please try connecting again.');
  req.session.metaState = null;

  // 1. code → short-lived user token
  const short = await get(`${config.meta.graph}/oauth/access_token`, {
    client_id: config.meta.appId,
    client_secret: config.meta.appSecret,
    redirect_uri: redirectUri(),
    code,
  });

  // 2. short → long-lived user token (~60 days). Page tokens derived from it don't expire.
  const long = await get(`${config.meta.graph}/oauth/access_token`, {
    grant_type: 'fb_exchange_token',
    client_id: config.meta.appId,
    client_secret: config.meta.appSecret,
    fb_exchange_token: short.access_token,
  });

  // 3. List Pages with their tokens and any linked IG Business account
  let url = `${config.meta.graph}/me/accounts`;
  let params = {
    access_token: long.access_token,
    fields: 'id,name,access_token,picture{url},instagram_business_account{id,username,name,profile_picture_url}',
    limit: 100,
  };
  const added = [];
  while (url) {
    const page = await get(url, params);
    for (const p of page.data || []) {
      upsert.run({
        platform: 'facebook',
        external_id: p.id,
        name: p.name,
        username: null,
        avatar: p.picture?.data?.url || null,
        access_token: encrypt(p.access_token),
        token_expires_at: null,
        parent_external_id: null,
      });
      added.push(`Facebook: ${p.name}`);

      const ig = p.instagram_business_account;
      if (ig) {
        upsert.run({
          platform: 'instagram',
          external_id: ig.id,
          name: ig.name || ig.username,
          username: ig.username,
          avatar: ig.profile_picture_url || null,
          access_token: encrypt(p.access_token), // IG Graph calls use the Page token
          token_expires_at: null,
          parent_external_id: p.id,
        });
        added.push(`Instagram: @${ig.username}`);
      }
    }
    url = page.paging?.next || null;
    params = undefined; // `next` already contains the query
  }
  return added;
}

module.exports = { authUrl, handleCallback, configured: () => !!(config.meta.appId && config.meta.appSecret) };
