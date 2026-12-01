const config = require('../config');
const { decrypt } = require('../crypto');
const { get, post } = require('../http');
const { mediaUrl } = require('./util');

const G = () => config.meta.graph;

function validate(p, media) {
  const errs = [];
  const videos = media.filter((m) => m.kind === 'video');
  if (!p.caption && !p.link && !media.length) errs.push('Facebook: add text, a link or media.');
  if (videos.length && media.length > 1) errs.push('Facebook: post either one video or images, not both.');
  if (media.length > 10) errs.push('Facebook: max 10 images per post.');
  return errs;
}

async function publish(account, p, media) {
  const token = decrypt(account.access_token);
  const pageId = account.external_id;

  if (media.length === 1 && media[0].kind === 'video') {
    const r = await post(`${G()}/${pageId}/videos`, {
      access_token: token,
      file_url: mediaUrl(media[0]),
      description: p.caption,
      title: p.title || undefined,
    });
    return { remoteId: r.id, permalink: `https://www.facebook.com/${r.id}` };
  }

  if (media.length === 1) {
    const r = await post(`${G()}/${pageId}/photos`, { access_token: token, url: mediaUrl(media[0]), caption: p.caption });
    const id = r.post_id || r.id;
    return { remoteId: id, permalink: `https://www.facebook.com/${id}` };
  }

  const form = { access_token: token, message: p.caption || undefined, link: p.link || undefined };
  if (media.length > 1) {
    // Upload photos unpublished, then attach them to a single feed post
    for (let i = 0; i < media.length; i++) {
      const ph = await post(`${G()}/${pageId}/photos`, { access_token: token, url: mediaUrl(media[i]), published: 'false' });
      form[`attached_media[${i}]`] = JSON.stringify({ media_fbid: ph.id });
    }
  }
  const r = await post(`${G()}/${pageId}/feed`, form);
  return { remoteId: r.id, permalink: `https://www.facebook.com/${r.id}` };
}

async function fetchAccountMetrics(account) {
  const token = decrypt(account.access_token);
  const r = await get(`${G()}/${account.external_id}`, { access_token: token, fields: 'followers_count,fan_count' });
  return { followers: r.followers_count ?? r.fan_count ?? null, posts_count: null, views: null };
}

async function fetchPostMetrics(account, remoteId) {
  const token = decrypt(account.access_token);
  try {
    const r = await get(`${G()}/${remoteId}`, {
      access_token: token,
      fields: 'shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)',
    });
    return {
      likes: r.reactions?.summary?.total_count || 0,
      comments: r.comments?.summary?.total_count || 0,
      shares: r.shares?.count || 0,
      views: 0,
      reach: 0,
    };
  } catch {
    // Video objects expose a different field set
    const r = await get(`${G()}/${remoteId}`, {
      access_token: token,
      fields: 'likes.summary(total_count).limit(0),comments.summary(total_count).limit(0)',
    });
    return { likes: r.likes?.summary?.total_count || 0, comments: r.comments?.summary?.total_count || 0, shares: 0, views: 0, reach: 0 };
  }
}

module.exports = { validate, publish, fetchAccountMetrics, fetchPostMetrics };
