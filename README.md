# SocialHub: a self-hosted, Metricool-style scheduler

You can use it to schedule and auto-publish posts to **Facebook Pages**, **Instagram Business/Creator** accounts and **YouTube** channels. It also shows them all on one calendar and tracks followers, engagement and the best times to post.

**Stack:** Node.js 20+, Express, SQLite (one file, no DB server), and a plain HTML/JS dashboard with no build step.

## Features
- **Calendar** (month view): click a day to schedule a post, or click a post to edit it or see its results
- **Composer:** post one caption and one set of media to several accounts at once. It checks each platform's rules as you type:
  - Instagram: feed image, Reel, carousel (up to 10 items) or Story
  - Facebook: text, link, photo, multi-photo or video
  - YouTube: video upload with title, tags, category, visibility and a *made for kids* flag
- **Queue:** Upcoming, Published, Failed and Drafts tabs. You can retry failed posts or duplicate a post as a new draft.
- **Auto-publishing worker:** checks for due posts every minute. On failure it retries with backoff (5, 10 and 15 min), and it recovers after a restart.
- **Analytics:** follower history per account, likes, comments, shares, views and reach per post, top posts, and a best-time-to-post heatmap built from your own results
- **Media library** with reusable uploads
- Access tokens are encrypted at rest (AES-256-GCM), and the dashboard is protected by a password

## Quick deploy (Oracle Cloud Always Free)
Create an Ubuntu VM. Open ports 80/443 in its VCN security list, and paste `deploy/oracle-cloud-init.sh` as the initialization script. After about 5 minutes the app is live at `https://<ip-with-dashes>.sslip.io`. On first visit you create your password. Then paste your Meta and Google keys under **Settings**; no `.env` editing is needed. To update later, run `sudo bash /opt/socialhub/app/deploy/update.sh`.

## 1. Run it locally
```bash
cp .env.example .env      # then fill it in (see below)
npm install
npm start                 # http://localhost:3000
```
Or use Docker: `docker build -t socialhub . && docker run -p 3000:3000 --env-file .env -v $PWD/data:/app/data -v $PWD/uploads:/app/uploads socialhub`

> **Important:** Instagram and Facebook *download* your media from `PUBLIC_URL/media/...`, so the app must be reachable over public HTTPS.
> - While testing, run `ngrok http 3000` and set `PUBLIC_URL` to the https ngrok address.
> - In production, host it on a VPS, Render, Railway or Fly.io behind HTTPS.

## 2. Meta app (Facebook + Instagram)
1. Go to https://developers.facebook.com, choose **Create app**, then pick the **Business** type.
2. Add the **Facebook Login for Business** product and set **Valid OAuth Redirect URIs** to `PUBLIC_URL/auth/meta/callback`.
3. Make sure each Instagram account is a **Business or Creator** account **linked to a Facebook Page**.
4. Request these permissions: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `read_insights`, `business_management`, `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`.
5. Copy the App ID and App Secret into `.env` as `META_APP_ID` and `META_APP_SECRET`.
6. In **Development mode** the app works for anyone with a role on it (admins, developers and testers), which is enough for your own pages. To connect other people's accounts, submit the app for **App Review** and complete Business Verification.

## 3. Google app (YouTube)
1. Go to https://console.cloud.google.com and create a project.
2. Enable **YouTube Data API v3**.
3. Under **OAuth consent screen**, choose External and add yourself as a test user.
4. Under **Credentials**, create an **OAuth client ID** of type *Web application*, with redirect URI `PUBLIC_URL/auth/google/callback`.
5. Copy the values into `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
6. **Note:** until Google completes its API audit of your project, videos uploaded through the API are locked to **private**. Request the audit through the YouTube API Services compliance form so uploads can be public. The default quota (10,000 units/day) allows about 6 uploads a day.

## 4. Connect accounts
Log in, open **Accounts**, then:
- Click **Connect Facebook Pages + Instagram**. One login imports every Page you manage and the Instagram accounts linked to them.
- Click **Connect YouTube channel**.

## Platform rules enforced
| | Facebook | Instagram | YouTube |
|---|---|---|---|
| Media | optional; 1 video **or** up to 10 images | required; JPEG images, up to 10 for a carousel | exactly 1 video |
| Text | 63,206 chars | 2,200 chars, 30 hashtags | title 100, description 5,000 |

## Project layout
```
src/
  server.js        Express app, login, OAuth routes
  api.js           REST API (accounts, media, posts, analytics)
  scheduler.js     cron worker: publish due posts + analytics snapshots
  db.js            SQLite schema
  crypto.js        token encryption
  auth/meta.js     Facebook Login → Page + IG tokens
  auth/google.js   YouTube OAuth + token refresh
  platforms/       facebook.js, instagram.js, youtube.js (validate / publish / metrics)
public/            dashboard (index.html, app.js, styles.css, login.html)
data/              SQLite database (created on first run)
uploads/           uploaded media
```

## Claude connector
In SocialHub, go to **Settings → Claude connector → Create connector link**. Then in Claude, go to **Settings → Connectors → Add custom connector** and paste the link. Claude can then list accounts, add media from links, create/schedule/publish posts and read analytics. The link contains a secret, so keep it private. Use **Regenerate** to revoke an old link.

## Auto-update
`deploy/update.sh` installs a systemd timer that pulls `main` from GitHub every 10 minutes and restarts the app when it changes.

## Extending
To add a new platform (TikTok, LinkedIn, X), create `src/platforms/<name>.js` exporting `validate`, `publish`, `fetchAccountMetrics` and `fetchPostMetrics`. Then add an OAuth module and register it in `platforms/index.js` and the `accounts.platform` CHECK constraint.

Meta renames insight metrics fairly often. If a reach or views number shows 0, check the current metric names in the Graph API changelog and adjust `fetchPostMetrics` in `platforms/instagram.js` or `platforms/facebook.js`.
