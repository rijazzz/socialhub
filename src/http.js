// Small fetch wrapper that throws readable errors from Graph / Google APIs.
class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function request(url, { method = 'GET', query, form, json, headers = {}, body } = {}) {
  const u = new URL(url);
  if (query) for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) u.searchParams.set(k, v);

  const init = { method, headers: { ...headers } };
  if (form) {
    init.body = new URLSearchParams(
      Object.fromEntries(Object.entries(form).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)]))
    );
  } else if (json) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(json);
  } else if (body) {
    init.body = body;
  }

  const res = await fetch(u, init);
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }

  if (!res.ok || data.error) {
    const e = data.error || {};
    const msg = (typeof e === 'string' ? e : e.message || e.error_user_msg) || data.error_description || `HTTP ${res.status}`;
    throw new ApiError(msg, res.status, data);
  }
  return { data, res };
}

const get = (url, query, opts = {}) => request(url, { ...opts, query }).then((r) => r.data);
const post = (url, form, opts = {}) => request(url, { ...opts, method: 'POST', form }).then((r) => r.data);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { request, get, post, sleep, ApiError };
