// The Worker: a standalone API that is a page's only way to reach the model.
// It serves no pages. The page lives on another origin, named in
// ALLOWED_ORIGINS.
//
//   GET  /api/config            what the page needs to start (Turnstile key, limits)
//   POST /api/session           issues a session token, in the JSON reply
//   POST /v1/chat/completions   the model; Authorization: Bearer <token>
//
// What keeps /v1/chat/completions to the allowed pages, in the order it is
// checked:
//
//   1. Origin. The request must carry an Origin that is listed in
//      ALLOWED_ORIGINS, and CORS headers are sent to those origins alone, so
//      another site's script can neither send the Authorization header (its
//      preflight fails) nor read a reply. With ALLOWED_ORIGINS empty,
//      everything is refused.
//   2. A session token signed with HMAC-SHA256, bound to the origin and to
//      the client's IP and User-Agent, short-lived. It is issued by
//      /api/session, which checks the origin and, when Turnstile is
//      configured, a Turnstile token from the page. It travels in a header,
//      not a cookie: browsers drop cross-site cookies, and a header is never
//      sent by the browser on its own, so there is nothing for CSRF to ride.
//   3. A per-IP rate limit (the Rate Limiting binding).
//   4. Strict quotas in a Durable Object: requests per session, requests per
//      IP per day, and requests and estimated tokens for everyone per day.
//   5. The request itself is rebuilt: the model is fixed here, output tokens
//      are capped, the body size and message count are capped, and only the
//      agent's own tools are accepted.
//
// None of this proves a request came from the page: a script outside a
// browser can send any Origin it likes. It makes the endpoint useless to
// other websites, expensive to script (most of all with Turnstile on), and
// bounded in cost whatever happens.

import { DurableObject } from 'cloudflare:workers';
import { mockStream } from './mock.js';

const DEFAULTS = {
  MODEL: '@cf/deepseek-ai/deepseek-v4.1-flash-1017',
  ALLOWED_TOOLS: 'read,bash,edit,write',
  ALLOWED_ORIGINS: '',
  ALLOW_REASONING: '0',
  MAX_OUTPUT_TOKENS: 4096,
  MAX_BODY_BYTES: 262144,
  MAX_MESSAGES: 400,
  SESSION_TTL_SECONDS: 1800,
  SESSION_MAX_REQUESTS: 80,
  IP_DAILY_REQUESTS: 300,
  GLOBAL_DAILY_REQUESTS: 5000,
  GLOBAL_DAILY_TOKENS: 10_000_000,
};

const cfg = (env, name) => {
  const v = env[name];
  if (v === undefined || v === '') return DEFAULTS[name];
  return typeof DEFAULTS[name] === 'number' ? Number(v) : String(v);
};

const enc = new TextEncoder();
const dec = new TextDecoder();

const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function sha256hex(s) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const quota = (env) => env.QUOTA.get(env.QUOTA.idFromName('global'));

// The HMAC key: the SESSION_SECRET secret if there is one, or else a random
// key the Durable Object makes once and keeps, so a first deploy needs no
// secret at all.
let cachedKey = null;
async function signingKey(env) {
  if (cachedKey) return cachedKey;
  const raw = env.SESSION_SECRET ? enc.encode(env.SESSION_SECRET) : unb64u(await quota(env).secret());
  cachedKey = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  return cachedKey;
}

function clientOf(request) {
  return {
    ip: request.headers.get('CF-Connecting-IP') ?? '0.0.0.0',
    ua: request.headers.get('User-Agent') ?? '',
  };
}

const origins = (env) => new Set(cfg(env, 'ALLOWED_ORIGINS').split(/[\s,]+/).map((o) => o.replace(/\/+$/, '')).filter(Boolean));

/** The request's Origin if it is an allowed one, or null. */
function allowedOrigin(request, env) {
  const origin = request.headers.get('Origin');
  return origin && origins(env).has(origin) ? origin : null;
}

async function issueSession(env, request, origin) {
  const { ip, ua } = clientOf(request);
  const ttl = cfg(env, 'SESSION_TTL_SECONDS');
  const payload = {
    sid: b64u(crypto.getRandomValues(new Uint8Array(12))),
    exp: Math.floor(Date.now() / 1000) + ttl,
    ip: (await sha256hex(ip)).slice(0, 16),
    ua: (await sha256hex(ua)).slice(0, 16),
    o: (await sha256hex(origin)).slice(0, 16),
  };
  const body = b64u(enc.encode(JSON.stringify(payload)));
  const sig = b64u(await crypto.subtle.sign('HMAC', await signingKey(env), enc.encode(body)));
  return `${body}.${sig}`;
}

async function readSession(env, request, origin) {
  const raw = /^Bearer\s+(\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!raw) return null;
  const [body, sig] = raw.split('.');
  if (!body || !sig) return null;
  let ok = false;
  try { ok = await crypto.subtle.verify('HMAC', await signingKey(env), unb64u(sig), enc.encode(body)); } catch { return null; }
  if (!ok) return null;
  let p;
  try { p = JSON.parse(dec.decode(unb64u(body))); } catch { return null; }
  if (typeof p?.sid !== 'string' || !(p.exp > Date.now() / 1000)) return null;
  const { ip, ua } = clientOf(request);
  if (p.ip !== (await sha256hex(ip)).slice(0, 16) || p.ua !== (await sha256hex(ua)).slice(0, 16)) return null;
  if (p.o !== (await sha256hex(origin)).slice(0, 16)) return null;
  return p;
}

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

// Errors in the shape OpenAI clients expect, so the agent prints the message.
const apiError = (status, message, type = 'invalid_request_error', headers = {}) => json(status, { error: { message, type, code: status } }, headers);

async function limited(binding, key) {
  if (!binding) return false;
  try { return !(await binding.limit({ key })).success; } catch { return false; }
}

async function verifyTurnstile(env, token, ip) {
  if (!env.TURNSTILE_SECRET_KEY) return true;
  if (typeof token !== 'string' || !token) return false;
  const form = new FormData();
  form.append('secret', env.TURNSTILE_SECRET_KEY);
  form.append('response', token);
  form.append('remoteip', ip);
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
    return (await r.json()).success === true;
  } catch { return false; }
}

async function handleSession(request, env, origin) {
  if (request.method !== 'POST') return apiError(405, 'POST only');
  const { ip } = clientOf(request);
  if (await limited(env.SESSION_RATE, `s:${ip}`)) return apiError(429, 'Too many sessions from this address. Wait a minute and reload.', 'rate_limit_error', { 'retry-after': '60' });
  let body = {};
  try { body = await request.json(); } catch {}
  if (!(await verifyTurnstile(env, body?.turnstile, ip))) return apiError(403, 'The browser check failed. Reload the page and try again.');
  const token = await issueSession(env, request, origin);
  return json(200, { ok: true, token, expiresIn: cfg(env, 'SESSION_TTL_SECONDS'), requests: cfg(env, 'SESSION_MAX_REQUESTS') });
}

const ROLES = new Set(['system', 'developer', 'user', 'assistant', 'tool']);
const EFFORTS = new Set(['none', 'low', 'high', 'max']);

/** The request Workers AI gets, rebuilt from the page's: nothing passes through unlisted. */
function rebuild(env, input) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.messages) || input.messages.length === 0) throw new Error('messages is required');
  if (input.messages.length > cfg(env, 'MAX_MESSAGES')) throw new Error('too many messages; start a new transcript with /new');
  for (const m of input.messages) if (!m || typeof m !== 'object' || !ROLES.has(m.role)) throw new Error('a message has an unknown role');
  const out = { messages: input.messages };

  const allowed = new Set(cfg(env, 'ALLOWED_TOOLS').split(',').map((s) => s.trim()).filter(Boolean));
  if (input.tools !== undefined) {
    if (!Array.isArray(input.tools) || input.tools.length > allowed.size) throw new Error('unexpected tools');
    for (const t of input.tools) if (t?.type !== 'function' || !allowed.has(t.function?.name)) throw new Error(`tool ${JSON.stringify(t?.function?.name ?? null)} is not one of this agent's`);
    if (input.tools.length) out.tools = input.tools;
  }
  if (out.tools && ['none', 'auto', 'required'].includes(input.tool_choice)) out.tool_choice = input.tool_choice;

  const max = cfg(env, 'MAX_OUTPUT_TOKENS');
  const asked = Number(input.max_completion_tokens ?? input.max_tokens);
  out.max_completion_tokens = Number.isFinite(asked) && asked > 0 ? Math.min(Math.floor(asked), max) : max;

  if (typeof input.temperature === 'number' && input.temperature >= 0 && input.temperature <= 2) out.temperature = input.temperature;
  if (typeof input.top_p === 'number' && input.top_p > 0 && input.top_p <= 1) out.top_p = input.top_p;

  // pi sends DeepSeek's `thinking` object beside reasoning_effort; Workers AI
  // documents reasoning_effort alone, so that is what goes upstream.
  let effort = 'none';
  if (cfg(env, 'ALLOW_REASONING') === '1' && input.thinking?.type !== 'disabled' && EFFORTS.has(input.reasoning_effort)) effort = input.reasoning_effort;
  out.reasoning_effort = effort;

  out.stream = input.stream === true;
  if (out.stream) out.stream_options = { include_usage: true };
  return out;
}

async function callModel(env, body) {
  const model = cfg(env, 'MODEL');
  if (env.MOCK_AI === '1') {
    return new Response(mockStream(body), { headers: { 'content-type': 'text/event-stream' } });
  }
  // With an account id and API token set, the OpenAI-compatible REST
  // endpoint, which is the one pi's own catalog uses for this model.
  // Otherwise the AI binding, which needs no secret.
  if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN) {
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model, ...body }),
    });
    return new Response(r.body, { status: r.status, headers: { 'content-type': r.headers.get('content-type') ?? 'application/json' } });
  }
  // The binding's documented inputs for this model don't list
  // stream_options, so it is left out here; the agent then estimates usage.
  const { stream_options, ...input } = body;
  const result = await env.AI.run(model, input);
  if (result instanceof ReadableStream) return new Response(result, { headers: { 'content-type': 'text/event-stream' } });
  return Response.json(result);
}

async function handleChat(request, env, origin) {
  if (request.method !== 'POST') return apiError(405, 'POST only');
  const session = await readSession(env, request, origin);
  if (!session) return apiError(401, 'No valid session. Reload the page.', 'authentication_error');
  const { ip } = clientOf(request);
  if (await limited(env.CHAT_RATE, `c:${ip}`)) return apiError(429, 'Slow down: too many requests this minute.', 'rate_limit_error', { 'retry-after': '20' });

  const maxBytes = cfg(env, 'MAX_BODY_BYTES');
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) return apiError(413, 'The conversation is too large for this demo. Type /new to start over.');
  const raw = await request.arrayBuffer();
  if (raw.byteLength > maxBytes) return apiError(413, 'The conversation is too large for this demo. Type /new to start over.');
  let body;
  try { body = rebuild(env, JSON.parse(dec.decode(raw))); } catch (e) { return apiError(400, String(e.message)); }

  // Charged before the call, at the worst case: about four bytes a token in,
  // and every output token allowed.
  const tokens = Math.ceil(raw.byteLength / 4) + body.max_completion_tokens;
  const day = new Date().toISOString().slice(0, 10);
  const verdict = await quota(env).charge(day, [
    { key: `s:${session.sid}`, n: 1, limit: cfg(env, 'SESSION_MAX_REQUESTS'), why: 'This session has used all its requests. Reload the page for a new one.' },
    { key: `ip:${session.ip}`, n: 1, limit: cfg(env, 'IP_DAILY_REQUESTS'), why: "You've reached today's limit for this demo. It resets at midnight UTC." },
    { key: 'all:req', n: 1, limit: cfg(env, 'GLOBAL_DAILY_REQUESTS'), why: 'The demo has used its budget for today. It resets at midnight UTC.' },
    { key: 'all:tok', n: tokens, limit: cfg(env, 'GLOBAL_DAILY_TOKENS'), why: 'The demo has used its budget for today. It resets at midnight UTC.' },
  ]);
  if (!verdict.ok) return apiError(429, verdict.why, 'rate_limit_error', { 'retry-after': '3600' });

  let res;
  try { res = await callModel(env, body); } catch (e) {
    return apiError(502, `The model call failed: ${e?.message ?? e}`, 'api_error');
  }
  const headers = new Headers({ 'content-type': res.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store', 'x-session-requests-left': String(verdict.left) });
  return new Response(res.body, { status: res.status, headers });
}

const EXPOSED = 'x-session-requests-left, retry-after';

/** The reply with the CORS headers for an allowed origin (or none), and the headers every reply gets. */
function finish(res, origin, url) {
  const h = new Headers(res.headers);
  h.append('vary', 'Origin');
  if (origin) {
    h.set('access-control-allow-origin', origin);
    h.set('access-control-expose-headers', EXPOSED);
  }
  h.set('x-content-type-options', 'nosniff');
  h.set('referrer-policy', 'no-referrer');
  if (!h.has('cache-control')) h.set('cache-control', 'no-store');
  if (url.protocol === 'https:') h.set('strict-transport-security', 'max-age=31536000');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

async function route(request, env, url, origin) {
  const known = url.pathname === '/v1/chat/completions' || url.pathname === '/api/session' || url.pathname === '/api/config';
  if (!known) return apiError(404, 'not found');
  if (!origin) return apiError(403, "not allowed: this origin is not one of the API's pages");

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'authorization, content-type',
        'access-control-max-age': '86400',
      },
    });
  }
  if (url.pathname === '/v1/chat/completions') return handleChat(request, env, origin);
  if (url.pathname === '/api/session') return handleSession(request, env, origin);
  if (request.method !== 'GET') return apiError(405, 'GET only');
  return json(200, {
    model: cfg(env, 'MODEL'),
    turnstileSiteKey: env.TURNSTILE_SECRET_KEY ? env.TURNSTILE_SITE_KEY ?? null : null,
    sessionRequests: cfg(env, 'SESSION_MAX_REQUESTS'),
    mock: env.MOCK_AI === '1',
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = allowedOrigin(request, env);
    return finish(await route(request, env, url, origin), origin, url);
  },
};

/**
 * The counters, in one Durable Object so they are exact: a table of
 * (day, key) -> count, emptied of old days as it goes. Also keeps the
 * session-signing key when there is no SESSION_SECRET.
 */
export class Quota extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS counters (day TEXT NOT NULL, key TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, key))');
    this.sql.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  }

  secret() {
    const row = this.sql.exec("SELECT value FROM kv WHERE key = 'secret'").toArray()[0];
    if (row) return row.value;
    const value = b64u(crypto.getRandomValues(new Uint8Array(32)));
    this.sql.exec("INSERT INTO kv (key, value) VALUES ('secret', ?)", value);
    return value;
  }

  /** Adds every item's n to its counter, or none of them if one would pass its limit. */
  charge(day, items) {
    if (this.day !== day) {
      this.sql.exec('DELETE FROM counters WHERE day < ?', day);
      this.day = day;
    }
    const now = items.map((it) => this.sql.exec('SELECT n FROM counters WHERE day = ? AND key = ?', day, it.key).toArray()[0]?.n ?? 0);
    for (let i = 0; i < items.length; i++) {
      if (now[i] + items[i].n > items[i].limit) return { ok: false, why: items[i].why, key: items[i].key };
    }
    for (const it of items) {
      this.sql.exec('INSERT INTO counters (day, key, n) VALUES (?, ?, ?) ON CONFLICT (day, key) DO UPDATE SET n = n + excluded.n', day, it.key, it.n);
    }
    return { ok: true, left: items[0].limit - now[0] - items[0].n };
  }
}
