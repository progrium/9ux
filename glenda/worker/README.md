# glenda-api-worker

The model API for the Glenda page, as a standalone Cloudflare Worker. It serves
no pages; the page lives on another origin.

    GET  /api/config            { model, turnstileSiteKey, sessionRequests, mock }
    POST /api/session           { turnstile? }  ->  { token, expiresIn, requests }
    POST /v1/chat/completions   OpenAI-style, with  Authorization: Bearer <token>

## Deploy

1. In `wrangler.jsonc`, set `ALLOWED_ORIGINS` to the page's origin
   (`https://example.com`; several separated by commas; no path, no `*`).
   Empty refuses everything.
2. `npm install && npx wrangler deploy`

Optional secrets, as before: `SESSION_SECRET`, `TURNSTILE_SECRET_KEY` (with the
`TURNSTILE_SITE_KEY` var), `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`.

`npm run dev:mock` runs it locally with the mock model, for a page on
`http://localhost:8788`. Without wrangler, `node mock-server.mjs [port]`
serves the same API with the mock model (`mock.js`) and open CORS; the
browser test `test/web/glenda.mjs` and `scripts/glenda.sh --mock` use it.

`ALLOWED_TOOLS` names the tools a request may offer the model. Glenda's
are `read,rc,edit,write`: her shell tool is `rc`, 9front's shell, not
`bash`.

## What changed from the combined Worker

- No static assets, no page CSP.
- Requests must carry an `Origin` listed in `ALLOWED_ORIGINS`; CORS headers go
  to those origins only. The same-origin, `Sec-Fetch-Site` and `X-Glenda-Page`
  checks are gone.
- The session is a token in the `/api/session` reply, sent back as
  `Authorization: Bearer`, in place of a cookie (browsers drop cross-site
  cookies). It is bound to the origin, IP and User-Agent.
- Rate limits, quotas, Turnstile and the request rebuilding are unchanged.

## What the page has to change (`web/app.js`)

    const API = 'https://glenda-api.<you>.workers.dev';
    let token = null;

    // config:   fetch(API + '/api/config')
    // session:
    const r = await fetch(API + '/api/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ turnstile }),
    });
    token = (await r.json()).token;

    // each model call (in handle):
    fetch(API + req.path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: req.body,
    });

Drop `credentials` and the `x-glenda-page` header. If the page sends a
Content-Security-Policy, add the API's origin to `connect-src`. With Turnstile
on, add the page's hostname to the Turnstile widget.
