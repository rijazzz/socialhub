const config = require('../config');
const { decrypt } = require('../crypto');
const { get, post, sleep } = require('../http');
const { mediaUrl } = require('./util');

const G = () => config.meta.graph;

function validate(p, media) {
  const errs = [];
  const type = p.options?.instagram?.type || 'feed';
  if (!media.length) errs.push('Instagram: at least one image or video is required.');
  if (media.length > 10) errs.push('Instagram: carousels take max 10 items.');
  if (type === 'story' && media.length > 1) errs.push('Instagram: a story takes one image or video.');
  if ((p.caption || '').length > 2200) errs.push('Instagram: caption is over 2,200 characters.');
  if (((p.caption || '').match(/#/g) || []).length > 30) errs.push('Instagram: max 30 hashtags.');
  if (media.some((m) => m.kind === 'image' && !/jpe?g$/i.test(m.mime))) errs.push('Instagram: images must be JPEG.');
  return errs;
}

async function waitForContainer(id, token, timeoutMs = 10 * 60 * 1000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const r = await get(`${G()}/${id}`, { access_token: token, fields: 'status_code,status' });
    if (r.status_code === 'FINISHED' || r.status_code === 'PUBLISHED') return;
    if (r.status_code === 'ERROR' || r.status_code === 'EXPIRED') throw new Error(`Instagram processing failed: ${r.status || r.status_code}`);
    await sleep(5000);
  }
  throw new Error('Instagram media processing timed out.');
}

async function createItem(igId, token, m, extra = {}) {
  const form = { access_token: token, ...extra };
  if (m.kind === 'video') {
    form.video_url = mediaUrl(m);
    if (!form.media_type) form.media_type = 'VIDEO';
  } else {
    form.image_url = mediaUrl(m);
  }
  const r = await post(`${G()}/${igId}/media`, form);
  return r.id;
}

async function publish(account, p, media) {
  const token = decrypt(account.access_token);
  const igId = account.external_id;
  const type = p.options?.instagram?.type || 'feed';
  let containerId;

  if (type === 'story') {
    containerId = await createItem(igId, token, media[0], { media_type: 'STORIES' });
  } else if (media.length === 1) {
    const m = media[0];
    containerId = await createItem(igId, token, m, m.kind === 'video'
      ? { media_type: 'REELS', caption: p.caption, share_to_feed: 'true' }
      : { caption: p.caption });
  } else {
    const children = [];
    for (const m of media) {
      const id = await createItem(igId, token, m, { is_carousel_item: 'true' });
      await waitForContainer(id, token);
      children.push(id);
    }
    const r = await post(`${G()}/${igId}/media`, {
      access_token: token,
      media_type: 'CAROUSEL',
      children: children.join(','),
      caption: p.caption,
    });
    containerId = r.id;
  }

  await waitForContainer(containerId, token);
  const pub = await post(`${G()}/${igId}/media_publish`, { access_token: token, creation_id: containerId });
  let permalink = null;
  try {
    permalink = (await get(`${G()}/${pub.id}`, { access_token: token, fields: 'permalink' })).permalink;
  } catch { /* stories have no permalink */ }
  return { remoteId: pub.id, permalink };
}

async function fetchAccountMetrics(account) {
  const token = decrypt(account.access_token);
  const r = await get(`${G()}/${account.external_id}`, { access_token: token, fields: 'followers_count,media_count' });
  return { followers: r.followers_count ?? null, posts_count: r.media_count ?? null, views: null };
}

async function fetchPostMetrics(account, remoteId) {
  const token = decrypt(account.access_token);
  const base = await get(`${G()}/${remoteId}`, { access_token: token, fields: 'like_count,comments_count' });
  const out = { likes: base.like_count || 0, comments: base.comments_count || 0, shares: 0, views: 0, reach: 0 };
  // Insight metric names change between API versions – try the modern set, then fall back.
  for (const metric of ['reach,views,shares', 'reach']) {
    try {
      const ins = await get(`${G()}/${remoteId}/insights`, { access_token: token, metric });
      for (const row of ins.data || []) {
        const v = row.values?.[0]?.value ?? row.total_value?.value ?? 0;
        if (row.name in out) out[row.name] = v;
      }
      break;
    } catch { /* try next */ }
  }
  return out;
}

module.exports = { validate, publish, fetchAccountMetrics, fetchPostMetrics };
