const fs = require('fs');
const path = require('path');
const config = require('../config');
const { get, ApiError } = require('../http');
const { getAccessToken } = require('../auth/google');

const API = 'https://www.googleapis.com/youtube/v3';

function validate(p, media) {
  const errs = [];
  const videos = media.filter((m) => m.kind === 'video');
  if (videos.length !== 1) errs.push('YouTube: attach exactly one video.');
  const title = p.title || '';
  if (!title.trim()) errs.push('YouTube: a title is required.');
  if (title.length > 100) errs.push('YouTube: title is over 100 characters.');
  if (/[<>]/.test(title + (p.caption || ''))) errs.push('YouTube: "<" and ">" are not allowed in title or description.');
  if ((p.caption || '').length > 5000) errs.push('YouTube: description is over 5,000 characters.');
  return errs;
}

async function publish(account, p, media) {
  const token = await getAccessToken(account);
  const video = media.find((m) => m.kind === 'video');
  const file = path.join(config.uploadDir, video.filename);
  const size = fs.statSync(file).size;
  const yt = p.options?.youtube || {};

  const meta = {
    snippet: {
      title: p.title,
      description: p.caption || '',
      tags: (yt.tags || '').split(',').map((t) => t.trim()).filter(Boolean),
      categoryId: String(yt.categoryId || '22'),
    },
    status: {
      privacyStatus: yt.privacy || 'public',
      selfDeclaredMadeForKids: !!yt.madeForKids,
    },
  };

  // 1. Start a resumable upload session
  const init = await fetch(`https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(size),
      'X-Upload-Content-Type': video.mime,
    },
    body: JSON.stringify(meta),
  });
  if (!init.ok) throw new ApiError(`YouTube upload init failed: ${await init.text()}`, init.status);
  const sessionUrl = init.headers.get('location');

  // 2. Stream the file
  const up = await fetch(sessionUrl, {
    method: 'PUT',
    headers: { 'Content-Length': String(size), 'Content-Type': video.mime },
    body: fs.createReadStream(file),
    duplex: 'half',
  });
  const body = await up.json().catch(() => ({}));
  if (!up.ok) throw new ApiError(body.error?.message || `YouTube upload failed (HTTP ${up.status})`, up.status, body);
  return { remoteId: body.id, permalink: `https://www.youtube.com/watch?v=${body.id}` };
}

async function fetchAccountMetrics(account) {
  const token = await getAccessToken(account);
  const r = await get(`${API}/channels`, { part: 'statistics', id: account.external_id }, { headers: { Authorization: `Bearer ${token}` } });
  const s = r.items?.[0]?.statistics || {};
  return {
    followers: s.hiddenSubscriberCount ? null : Number(s.subscriberCount || 0),
    posts_count: Number(s.videoCount || 0),
    views: Number(s.viewCount || 0),
  };
}

async function fetchPostMetrics(account, remoteId) {
  const token = await getAccessToken(account);
  const r = await get(`${API}/videos`, { part: 'statistics', id: remoteId }, { headers: { Authorization: `Bearer ${token}` } });
  const s = r.items?.[0]?.statistics || {};
  return { likes: Number(s.likeCount || 0), comments: Number(s.commentCount || 0), shares: 0, views: Number(s.viewCount || 0), reach: 0 };
}

module.exports = { validate, publish, fetchAccountMetrics, fetchPostMetrics };
