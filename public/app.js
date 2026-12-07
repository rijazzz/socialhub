/* SocialHub dashboard – vanilla JS, no build step. */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtN = (n) => (n == null ? '–' : Intl.NumberFormat('en', { notation: n >= 10000 ? 'compact' : 'standard' }).format(n));
const PF = { facebook: 'f', instagram: 'ig', youtube: '▶' };
const pfBadge = (p) => `<span class="pf ${p}" title="${p}">${PF[p]}</span>`;
const LIMITS = { facebook: 63206, instagram: 2200, youtube: 5000 };
const COLORS = ['#4f46e5', '#d62976', '#ff0000', '#1877f2', '#16a34a', '#f59e0b', '#0ea5e9', '#7c3aed'];

const state = { accounts: [], status: {}, cal: startOfMonth(new Date()), queueTab: 'upcoming', editing: null, media: [], picked: new Set() };

async function api(path, opts = {}) {
  const init = { ...opts, headers: { ...(opts.headers || {}) } };
  if (opts.body && !(opts.body instanceof FormData)) { init.body = JSON.stringify(opts.body); init.headers['Content-Type'] = 'application/json'; }
  const r = await fetch(`/api${path}`, init);
  if (r.status === 401) { location.href = '/login.html'; throw new Error('Logged out'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `Error ${r.status}`), { data });
  return data;
}
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms); }

function startOfMonth(d) { return new Date(d.getFullYear(), d.getMonth(), 1); }
function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
function toLocalInput(ms) { const d = new Date(ms); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); }
const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const fmtDT = (ms) => new Date(ms).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// ---------------- Routing ----------------
function route() {
  const [view, q] = (location.hash.slice(1) || 'calendar').split('?');
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
  $$('nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === view));
  const params = new URLSearchParams(q || '');
  ({ calendar: renderCalendar, queue: renderQueue, analytics: renderAnalytics, media: renderMedia, accounts: () => renderAccounts(params), settings: renderSettings }[view] || renderCalendar)();
}
window.addEventListener('hashchange', route);

// ---------------- Accounts ----------------
async function loadAccounts() { state.accounts = await api('/accounts'); }

async function renderAccounts(params) {
  const flash = $('#flash');
  flash.innerHTML = params?.get('connected') ? `<div class="flash ok">Connected: ${esc(params.get('connected'))}</div>`
    : params?.get('error') ? `<div class="flash err">${esc(params.get('error'))}</div>` : '';
  await loadAccounts();
  const list = $('#accountList');
  if (!state.accounts.length) { list.innerHTML = '<div class="empty">No accounts yet. Connect one above.</div>'; return; }
  list.innerHTML = state.accounts.map((a) => `
    <div class="item">
      <img class="avatar" src="${esc(a.avatar || '')}" alt="" onerror="this.style.visibility='hidden'">
      <div class="body">
        <div><b>${esc(a.name)}</b> ${a.username ? `<span class="muted">@${esc(a.username.replace(/^@/, ''))}</span>` : ''}</div>
        <div class="meta">${pfBadge(a.platform)} ${a.platform} ${a.active ? '' : '<span class="badge">paused</span>'}</div>
      </div>
      <button class="btn ghost" data-toggle="${a.id}" data-active="${a.active ? 1 : 0}">${a.active ? 'Pause' : 'Resume'}</button>
      <button class="btn ghost danger" data-remove="${a.id}">Remove</button>
    </div>`).join('');
  list.onclick = async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.toggle) await api(`/accounts/${t.dataset.toggle}`, { method: 'PATCH', body: { active: t.dataset.active !== '1' } });
    if (t.dataset.remove && confirm('Remove this account? Its scheduled posts to it will be removed too.')) await api(`/accounts/${t.dataset.remove}`, { method: 'DELETE' });
    renderAccounts();
  };
}

// ---------------- Calendar ----------------
async function renderCalendar() {
  const m = state.cal;
  $('#calTitle').textContent = m.toLocaleDateString([], { month: 'long', year: 'numeric' });
  const start = new Date(m); start.setDate(1 - ((m.getDay() + 6) % 7)); // Monday-first
  const end = new Date(start); end.setDate(start.getDate() + 42);
  const posts = await api(`/posts?from=${start.getTime()}&to=${end.getTime()}`);
  const today = new Date();
  let html = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<div class="cal-dow">${d}</div>`).join('');
  for (let i = 0; i < 42; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    const dayPosts = posts.filter((p) => sameDay(new Date(p.scheduled_at), d));
    const cls = [d.getMonth() !== m.getMonth() && 'other', sameDay(d, today) && 'today', d < today && !sameDay(d, today) && 'past'].filter(Boolean).join(' ');
    html += `<div class="cal-day ${cls}" data-date="${d.getTime()}"><span class="num">${d.getDate()}</span>
      ${dayPosts.map((p) => `<div class="chip ${p.status}" data-post="${p.id}" title="${esc(p.title || p.caption)}">
        ${[...new Set(p.targets.map((t) => t.platform))].map(pfBadge).join('')}
        <span>${fmtTime(p.scheduled_at)}</span><span class="t">${esc((p.title || p.caption || '').slice(0, 40))}</span></div>`).join('')}
    </div>`;
  }
  const grid = $('#calGrid');
  grid.innerHTML = html;
  grid.onclick = (e) => {
    const chip = e.target.closest('[data-post]');
    if (chip) return openComposer(Number(chip.dataset.post));
    const day = e.target.closest('[data-date]');
    if (day) {
      const d = new Date(Number(day.dataset.date)); const now = new Date();
      d.setHours(10, 0, 0, 0);
      if (d < now) { d.setTime(now.getTime() + 15 * 60000); }
      openComposer(null, d.getTime());
    }
  };
}
$('#calPrev').onclick = () => { state.cal = new Date(state.cal.getFullYear(), state.cal.getMonth() - 1, 1); renderCalendar(); };
$('#calNext').onclick = () => { state.cal = new Date(state.cal.getFullYear(), state.cal.getMonth() + 1, 1); renderCalendar(); };
$('#calToday').onclick = () => { state.cal = startOfMonth(new Date()); renderCalendar(); };

// ---------------- Queue ----------------
$('#queueTabs').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  state.queueTab = b.dataset.q; $$('#queueTabs button').forEach((x) => x.classList.toggle('active', x === b)); renderQueue();
};
function postItem(p) {
  const thumb = p.media[0];
  const thumbHtml = thumb ? (thumb.kind === 'video' ? `<video class="thumb" src="${thumb.url}" muted preload="metadata"></video>` : `<img class="thumb" src="${thumb.url}" alt="">`) : '<div class="thumb"></div>';
  return `<div class="item" data-post="${p.id}" style="cursor:pointer">${thumbHtml}
    <div class="body"><div class="text"><b>${esc(p.title || '')}</b> ${esc(p.caption || '(no text)')}</div>
      <div class="meta"><span class="badge ${p.status}">${p.status}</span>
        ${p.scheduled_at ? fmtDT(p.scheduled_at) : 'No date'} ·
        ${p.targets.map((t) => `${pfBadge(t.platform)} ${esc(t.account_name)} ${t.status !== 'pending' ? `<span class="badge ${t.status}">${t.status}</span>` : ''}`).join(' ')}
      </div></div></div>`;
}
async function renderQueue() {
  const now = Date.now(); let posts;
  if (state.queueTab === 'drafts') posts = await api('/posts?drafts=1');
  else if (state.queueTab === 'upcoming') posts = (await api(`/posts?from=${now - 36e5}&to=${now + 4e10}`)).filter((p) => ['scheduled', 'publishing'].includes(p.status));
  else {
    posts = (await api(`/posts?from=${now - 180 * 864e5}&to=${now + 36e5}`)).reverse();
    posts = posts.filter((p) => (state.queueTab === 'published' ? ['published', 'partial'] : ['failed', 'partial']).includes(p.status));
  }
  const list = $('#queueList');
  list.innerHTML = posts.length ? posts.map(postItem).join('') : '<div class="empty">Nothing here.</div>';
  list.onclick = (e) => { const it = e.target.closest('[data-post]'); if (it) openComposer(Number(it.dataset.post)); };
}

// ---------------- Media ----------------
async function uploadFiles(files) {
  if (!files.length) return [];
  const fd = new FormData(); [...files].forEach((f) => fd.append('files', f));
  toast(`Uploading ${files.length} file(s)…`, 60000);
  const rows = await api('/media', { method: 'POST', body: fd });
  toast('Uploaded');
  return rows;
}
function tile(m, extra = '') {
  return `<div class="tile ${extra}" data-media="${m.id}">${m.kind === 'video' ? `<video src="${m.url}" muted preload="metadata"></video>` : `<img src="${m.url}" alt="" loading="lazy">`}
    <span class="kind">${m.kind}</span></div>`;
}
async function renderMedia() {
  const items = await api('/media');
  const g = $('#mediaGrid');
  g.innerHTML = items.length ? items.map((m) => tile(m).replace('</div>', `<button class="del" data-del="${m.id}">✕</button></div>`)).join('') : '<div class="empty">Upload images and videos to reuse them in posts.</div>';
  g.onclick = async (e) => { const d = e.target.closest('[data-del]'); if (d && confirm('Delete this file?')) { await api(`/media/${d.dataset.del}`, { method: 'DELETE' }); renderMedia(); } };
}
$('#mediaUpload').onchange = async (e) => { await uploadFiles(e.target.files); e.target.value = ''; renderMedia(); };

// ---------------- Composer ----------------
const dlg = $('#composer');
let mediaCache = new Map();
let selectedMedia = [];

function selectedPlatforms() {
  const ids = $$('#accountPicker input:checked').map((i) => Number(i.value));
  return new Set(state.accounts.filter((a) => ids.includes(a.id)).map((a) => a.platform));
}
function renderSelectedMedia() {
  $('#selectedMedia').innerHTML = selectedMedia.map((m) => tile(m).replace('</div>', `<button type="button" class="del" data-unpick="${m.id}">✕</button></div>`)).join('');
}
function updateComposerUI() {
  const pfs = selectedPlatforms();
  $('#ytTitleWrap').hidden = !pfs.has('youtube');
  $('#ytOpts').hidden = !pfs.has('youtube');
  $('#igOpts').hidden = !pfs.has('instagram');
  $('#fbLinkWrap').hidden = !pfs.has('facebook');
  $$('#accountPicker .acc-opt').forEach((el) => el.classList.toggle('on', $('input', el).checked));
  const limit = Math.min(...[...pfs].map((p) => LIMITS[p]), Infinity);
  const len = $('#caption').value.length;
  const c = $('#captionCount');
  c.textContent = Number.isFinite(limit) ? `${len} / ${limit.toLocaleString()}` : `${len}`;
  c.classList.toggle('over', len > limit);
  $('#ytTitleCount').textContent = `${$('#ytTitle').value.length} / 100`;
  clearTimeout(updateComposerUI._t); updateComposerUI._t = setTimeout(liveValidate, 400);
}
function collect() {
  return {
    account_ids: $$('#accountPicker input:checked').map((i) => Number(i.value)),
    caption: $('#caption').value, title: $('#ytTitle').value, link: $('#fbLink').value,
    media_ids: selectedMedia.map((m) => m.id),
    scheduled_at: $('#when').value ? new Date($('#when').value).getTime() : null,
    options: {
      instagram: { type: $('#igType').value },
      youtube: { privacy: $('#ytPrivacy').value, tags: $('#ytTags').value, categoryId: $('#ytCategory').value, madeForKids: $('#ytKids').checked },
    },
  };
}
async function liveValidate() {
  const body = collect();
  if (!body.account_ids.length) { $('#errors').hidden = true; return; }
  const { errors } = await api('/validate', { method: 'POST', body });
  $('#errors').hidden = !errors.length;
  $('#errors').textContent = errors.join('\n');
}

async function openComposer(postId = null, dateMs = null) {
  if (!state.accounts.length) await loadAccounts();
  const active = state.accounts.filter((a) => a.active);
  let p = null;
  if (postId) p = await api(`/posts/${postId}`);
  state.editing = p;
  const locked = p && ['publishing', 'published', 'partial'].includes(p.status);
  const chosen = new Set(p ? p.targets.map((t) => t.account_id) : []);

  $('#composeTitle').textContent = p ? (locked ? 'Post details' : 'Edit post') : 'New post';
  $('#accountPicker').innerHTML = active.length ? active.map((a) => `
    <label class="acc-opt"><input type="checkbox" value="${a.id}" ${chosen.has(a.id) ? 'checked' : ''}>
      <img src="${esc(a.avatar || '')}" alt="" onerror="this.style.display='none'">${pfBadge(a.platform)} ${esc(a.name)}</label>`).join('')
    : '<span class="muted">No accounts connected — <a href="#accounts">connect one</a>.</span>';
  $('#caption').value = p?.caption || '';
  $('#ytTitle').value = p?.title || '';
  $('#fbLink').value = p?.link || '';
  $('#igType').value = p?.options?.instagram?.type || 'feed';
  const yt = p?.options?.youtube || {};
  $('#ytPrivacy').value = yt.privacy || 'public'; $('#ytTags').value = yt.tags || ''; $('#ytCategory').value = yt.categoryId || '22'; $('#ytKids').checked = !!yt.madeForKids;
  $('#when').value = toLocalInput(p?.scheduled_at || dateMs || Date.now() + 60 * 60000);
  $('#tzNote').textContent = `Your time zone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
  selectedMedia = p?.media || [];
  renderSelectedMedia();
  $('#libraryPicker').hidden = true;
  $('#errors').hidden = true;

  // Per-account result (after publishing)
  $('#targetStatus').innerHTML = p && p.status !== 'draft' && p.status !== 'scheduled' ? `<h4>Results</h4>` + p.targets.map((t) => `
    <div class="item">${pfBadge(t.platform)}<div class="body"><div>${esc(t.account_name)} <span class="badge ${t.status}">${t.status}</span></div>
    ${t.permalink ? `<div class="meta"><a href="${esc(t.permalink)}" target="_blank" rel="noopener">View post ↗</a></div>` : ''}
    ${t.error ? `<div class="meta" style="color:var(--failed)">${esc(t.error)}</div>` : ''}</div></div>`).join('')
    + (p.targets.some((t) => t.status === 'failed') ? '<button type="button" class="btn ghost" id="retryBtn">Retry failed</button>' : '')
    + '<button type="button" class="btn ghost" id="dupBtn">Duplicate as new draft</button>' : '';

  $$('#composeForm input, #composeForm textarea, #composeForm select').forEach((el) => (el.disabled = !!locked));
  $('#saveDraft').hidden = $('#publishNow').hidden = $('#schedulePost').hidden = !!locked;
  $('#deletePost').hidden = !p;
  updateComposerUI();
  dlg.showModal();
}

$('#composeBtn').onclick = () => openComposer();
$('#composeClose').onclick = () => dlg.close();
$('#composeForm').addEventListener('input', updateComposerUI);
$('#composeForm').addEventListener('change', updateComposerUI);
$('#selectedMedia').onclick = (e) => { const u = e.target.closest('[data-unpick]'); if (u) { selectedMedia = selectedMedia.filter((m) => m.id !== Number(u.dataset.unpick)); renderSelectedMedia(); updateComposerUI(); } };
$('#composeUpload').onchange = async (e) => { const rows = await uploadFiles(e.target.files); e.target.value = ''; selectedMedia.push(...rows); renderSelectedMedia(); updateComposerUI(); };
$('#pickFromLibrary').onclick = async () => {
  const lib = $('#libraryPicker');
  if (!lib.hidden) { lib.hidden = true; return; }
  const items = await api('/media'); items.forEach((m) => mediaCache.set(m.id, m));
  lib.innerHTML = items.length ? items.map((m) => tile(m, selectedMedia.some((s) => s.id === m.id) ? 'picked' : '')).join('') : '<span class="muted">Library is empty.</span>';
  lib.hidden = false;
};
$('#libraryPicker').onclick = (e) => {
  const t = e.target.closest('[data-media]'); if (!t) return;
  const id = Number(t.dataset.media);
  if (selectedMedia.some((m) => m.id === id)) selectedMedia = selectedMedia.filter((m) => m.id !== id);
  else selectedMedia.push(mediaCache.get(id));
  t.classList.toggle('picked'); renderSelectedMedia(); updateComposerUI();
};
$('#targetStatus').onclick = async (e) => {
  if (e.target.id === 'retryBtn') { await api(`/posts/${state.editing.id}/retry`, { method: 'POST' }); toast('Retrying…'); dlg.close(); refreshCurrent(); }
  if (e.target.id === 'dupBtn') { const d = await api(`/posts/${state.editing.id}/duplicate`, { method: 'POST' }); openComposer(d.id); }
};

async function save(mode) {
  const body = { ...collect(), mode };
  const btns = $$('.dlg-foot .btn'); btns.forEach((b) => (b.disabled = true));
  try {
    const id = state.editing?.id;
    await api(id ? `/posts/${id}` : '/posts', { method: id ? 'PUT' : 'POST', body });
    toast(mode === 'now' ? 'Publishing now…' : mode === 'schedule' ? 'Scheduled ✓' : 'Draft saved');
    dlg.close(); refreshCurrent();
  } catch (e) {
    $('#errors').hidden = false; $('#errors').textContent = e.message;
  } finally { btns.forEach((b) => (b.disabled = false)); }
}
$('#saveDraft').onclick = () => save('draft');
$('#schedulePost').onclick = () => save('schedule');
$('#publishNow').onclick = () => confirm('Publish to the selected accounts right now?') && save('now');
$('#deletePost').onclick = async () => {
  if (!confirm('Delete this post from SocialHub? (Already-published posts stay live on the platforms.)')) return;
  await api(`/posts/${state.editing.id}`, { method: 'DELETE' }); dlg.close(); refreshCurrent();
};
function refreshCurrent() { route(); }

// ---------------- Analytics ----------------
$('#anPlatform').onchange = renderAnalytics; $('#anDays').onchange = renderAnalytics;
$('#anRefresh').onclick = async (e) => { e.target.disabled = true; toast('Fetching latest numbers…', 60000); try { await api('/analytics/refresh', { method: 'POST' }); toast('Updated'); } finally { e.target.disabled = false; } renderAnalytics(); };

async function renderAnalytics() {
  const d = await api(`/analytics?days=${$('#anDays').value}&platform=${$('#anPlatform').value}`);
  const followers = d.accounts.reduce((s, a) => s + (a.followers || 0), 0);
  const change = d.accounts.reduce((s, a) => s + (a.followers_change || 0), 0);
  const eng = d.totals.likes + d.totals.comments + d.totals.shares;
  const kpi = (l, v, sub = '') => `<div class="kpi"><div class="l">${l}</div><div class="v">${v}</div>${sub}</div>`;
  $('#kpis').innerHTML = [
    kpi('Followers', fmtN(followers), `<div class="${change >= 0 ? 'up' : 'down'} small">${change >= 0 ? '▲' : '▼'} ${fmtN(Math.abs(change))} in ${d.days}d</div>`),
    kpi('Posts published', fmtN(d.totals.posts)),
    kpi('Engagement', fmtN(eng), `<div class="muted small">${d.totals.posts ? fmtN(Math.round(eng / d.totals.posts)) + ' per post' : ''}</div>`),
    kpi('Views', fmtN(d.totals.views)),
    kpi('Reach', fmtN(d.totals.reach)),
    kpi('Likes · Comments', `${fmtN(d.totals.likes)} · ${fmtN(d.totals.comments)}`),
  ].join('');

  $('#followersChart').innerHTML = lineChart(d.accounts.filter((a) => a.series.length));
  $('#heatmap').innerHTML = heatmap(d.best_times);
  $('#accountStats').innerHTML = d.accounts.length ? `<table><tr><th>Account</th><th class="n">Followers</th><th class="n">Change</th><th class="n">Total views</th></tr>
    ${d.accounts.map((a) => `<tr><td>${pfBadge(a.platform)} ${esc(a.name)}</td><td class="n">${fmtN(a.followers)}</td>
    <td class="n ${a.followers_change > 0 ? 'up' : a.followers_change < 0 ? 'down' : ''}">${a.followers_change == null ? '–' : (a.followers_change > 0 ? '+' : '') + fmtN(a.followers_change)}</td>
    <td class="n">${fmtN(a.views)}</td></tr>`).join('')}</table>` : '<div class="muted">No accounts connected.</div>';
  $('#topPosts').innerHTML = d.top_posts.length ? `<table><tr><th>Post</th><th>Published</th><th class="n">Likes</th><th class="n">Comments</th><th class="n">Shares</th><th class="n">Views</th><th class="n">Reach</th></tr>
    ${d.top_posts.map((p) => `<tr><td>${pfBadge(p.platform)} ${p.permalink ? `<a href="${esc(p.permalink)}" target="_blank" rel="noopener">` : ''}${esc((p.title || p.caption || '(no text)').slice(0, 60))}${p.permalink ? '</a>' : ''}<div class="muted small">${esc(p.account_name)}</div></td>
    <td>${fmtDT(p.published_at)}</td><td class="n">${fmtN(p.likes)}</td><td class="n">${fmtN(p.comments)}</td><td class="n">${fmtN(p.shares)}</td><td class="n">${fmtN(p.views)}</td><td class="n">${fmtN(p.reach)}</td></tr>`).join('')}</table>`
    : '<div class="muted">No published posts in this period yet. Numbers refresh every few hours, or press Refresh.</div>';
}

function lineChart(accounts) {
  if (!accounts.length) return '<div class="muted">Follower history builds up as snapshots are taken (every 6 hours by default).</div>';
  const W = 520, H = 200, P = 34;
  const pts = accounts.flatMap((a) => a.series.filter((s) => s[1] != null));
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs) || x0 + 1, y0 = Math.min(...ys), y1 = Math.max(...ys);
  const sx = (x) => P + ((x - x0) / (x1 - x0 || 1)) * (W - P - 8);
  const sy = (y) => H - 20 - ((y - y0) / (y1 - y0 || 1)) * (H - 36);
  const lines = accounts.map((a, i) => {
    const s = a.series.filter((p) => p[1] != null);
    return `<polyline fill="none" stroke="${COLORS[i % COLORS.length]}" stroke-width="2" points="${s.map((p) => `${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`).join(' ')}"/>`;
  }).join('');
  const axis = `<text x="4" y="${sy(y1) + 4}" font-size="10" fill="#6b7385">${fmtN(y1)}</text><text x="4" y="${sy(y0) + 4}" font-size="10" fill="#6b7385">${fmtN(y0)}</text>
    <text x="${P}" y="${H - 4}" font-size="10" fill="#6b7385">${new Date(x0).toLocaleDateString()}</text>
    <text x="${W - 8}" y="${H - 4}" font-size="10" fill="#6b7385" text-anchor="end">${new Date(x1).toLocaleDateString()}</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" width="100%">${axis}${lines}</svg>
    <div class="chart-legend">${accounts.map((a, i) => `<span><i style="background:${COLORS[i % COLORS.length]}"></i>${esc(a.name)}</span>`).join('')}</div>`;
}

function heatmap(grid) {
  const max = Math.max(1, ...grid.flat().filter((v) => v != null));
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const order = [1, 2, 3, 4, 5, 6, 0];
  let html = '<div class="heat"><span></span>' + Array.from({ length: 24 }, (_, h) => `<span style="text-align:center">${h % 3 === 0 ? h : ''}</span>`).join('');
  for (const d of order) {
    html += `<span>${days[d]}</span>` + grid[d].map((v, h) => `<div class="c" title="${days[d]} ${h}:00 — ${v == null ? 'no posts' : v + ' avg engagement'}"
      style="${v != null ? `background:color-mix(in srgb, #4f46e5 ${Math.round(15 + (v / max) * 85)}%, #eef0f5)` : ''}"></div>`).join('');
  }
  const hasData = grid.flat().some((v) => v != null);
  return html + '</div>' + (hasData ? '' : '<p class="muted small">Fills in from your own published posts\' engagement.</p>');
}

// ---------------- Settings ----------------
async function renderSettings() {
  const s = await api('/settings');
  const f = $('#keysForm');
  $('#metaRedirect').textContent = s.meta_redirect;
  $('#googleRedirect').textContent = s.google_redirect;
  f.meta_app_id.value = s.meta_app_id || '';
  f.google_client_id.value = s.google_client_id || '';
  f.meta_config_id.value = s.meta_config_id || '';
  f.meta_app_secret.value = ''; f.google_client_secret.value = '';
  $('#metaSecretState').textContent = s.meta_app_secret_set ? '(saved ✓)' : '(not set)';
  $('#googleSecretState').textContent = s.google_client_secret_set ? '(saved ✓)' : '(not set)';
  const c = await api('/connector');
  $('#connectorUrl').textContent = c.url || 'No link yet';
  $('#connectorBtn').textContent = c.url ? 'Regenerate link' : 'Create connector link';
}
$('#connectorBtn').onclick = async () => {
  const had = $('#connectorUrl').textContent.startsWith('http');
  if (had && !confirm('Create a new link? The old link will stop working in Claude.')) return;
  const r = await api('/connector/regenerate', { method: 'POST' });
  $('#connectorUrl').textContent = r.url;
  $('#connectorBtn').textContent = 'Regenerate link';
  toast('Connector link ready — tap it to copy');
};
$('#keysForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  await api('/settings', { method: 'PUT', body: Object.fromEntries(new FormData(f)) });
  toast('Keys saved'); renderSettings();
};
$('#pwForm').onsubmit = async (e) => {
  e.preventDefault();
  try { await api('/password', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('Password changed'); e.target.reset(); }
  catch (err) { toast(err.message, 4000); }
};
$$('code.copy').forEach((c) => (c.onclick = () => { navigator.clipboard?.writeText(c.textContent); toast('Copied'); }));

// ---------------- Boot ----------------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
$('#logoutBtn').onclick = async () => { await fetch('/logout', { method: 'POST' }); location.href = '/login.html'; };
(async () => {
  state.status = await api('/status');
  await loadAccounts();
  route();
  setInterval(() => { if (!dlg.open && ['', '#calendar', '#queue'].includes(location.hash.split('?')[0])) route(); }, 60000);
})();
