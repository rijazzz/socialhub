require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.join(__dirname, '..');
const dataDir = path.join(root, 'data');
fs.mkdirSync(dataDir, { recursive: true });

// Master key: from ENCRYPTION_KEY, or auto-generated once into data/secret.key (never leaves the server).
let masterKey = process.env.ENCRYPTION_KEY || '';
if (!/^[0-9a-f]{64}$/i.test(masterKey)) {
  const keyFile = path.join(dataDir, 'secret.key');
  if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  masterKey = fs.readFileSync(keyFile, 'utf8').trim();
}

// Settings saved from the dashboard (lazy to avoid a require cycle with db.js)
const setting = (k) => require('./settings').get(k) || '';

const config = {
  port: Number(process.env.PORT || 3000),
  publicUrl: (process.env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, ''),
  envAdminPassword: process.env.ADMIN_PASSWORD || '',
  sessionSecret: process.env.SESSION_SECRET || crypto.createHash('sha256').update(masterKey + ':session').digest('hex'),
  encryptionKey: masterKey,
  meta: {
    get appId() { return process.env.META_APP_ID || setting('meta_app_id'); },
    get appSecret() { return process.env.META_APP_SECRET || setting('meta_app_secret'); },
    version: process.env.META_GRAPH_VERSION || 'v23.0',
  },
  google: {
    get clientId() { return process.env.GOOGLE_CLIENT_ID || setting('google_client_id'); },
    get clientSecret() { return process.env.GOOGLE_CLIENT_SECRET || setting('google_client_secret'); },
  },
  analyticsCron: process.env.ANALYTICS_CRON || '0 */6 * * *',
  maxAttempts: Number(process.env.MAX_PUBLISH_ATTEMPTS || 3),
  dataDir,
  uploadDir: path.join(root, 'uploads'),
  publicDir: path.join(root, 'public'),
};

config.meta.graph = `https://graph.facebook.com/${config.meta.version}`;

module.exports = config;
