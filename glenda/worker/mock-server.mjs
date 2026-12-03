// The glenda-api Worker's three routes, with the mock model, on plain
// Node: no wrangler, no Cloudflare account. For the page's browser test
// (test/web/glenda.mjs) and for Glenda on h9 natively (scripts/glenda.sh
// --mock). It checks nothing: every origin is allowed and any token works.
//
//   node glenda/worker/mock-server.mjs [port]     (default 8787)
import { createServer } from 'node:http';
import { mockStream } from './mock.js';

const port = Number(process.argv[2] ?? 8787);

function cors(req, res) {
  res.setHeader('access-control-allow-origin', req.headers.origin ?? '*');
  res.setHeader('access-control-allow-headers', 'authorization, content-type');
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  res.setHeader('access-control-expose-headers', 'x-session-requests-left, retry-after');
  res.setHeader('vary', 'Origin');
}

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

let left = 80;
createServer(async (req, res) => {
  cors(req, res);
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  const url = new URL(req.url, 'http://localhost');
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks).toString();
  switch (url.pathname) {
    case '/api/config':
      return json(res, 200, { model: 'mock', turnstileSiteKey: null, sessionRequests: 80, mock: true });
    case '/api/session':
      left = 80;
      return json(res, 200, { ok: true, token: 'mock-token', expiresIn: 1800, requests: 80 });
    case '/v1/chat/completions': {
      if (!/^Bearer \S+/.test(req.headers.authorization ?? '')) return json(res, 401, { error: { message: 'No valid session.', type: 'authentication_error' } });
      let input;
      try { input = JSON.parse(body); } catch { return json(res, 400, { error: { message: 'bad JSON' } }); }
      console.log(`chat: ${input.messages?.length} messages, tools ${(input.tools ?? []).map((t) => t.function?.name).join(',')}`);
      const last = input.messages?.at(-1);
      if (last?.role === 'tool') console.log(`tool result: ${JSON.stringify(typeof last.content === 'string' ? last.content : last.content?.map((c) => c.text ?? '').join(''))}`);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'x-session-requests-left': String(--left) });
      const reader = mockStream(input).getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(value);
      }
      return res.end();
    }
    default:
      return json(res, 404, { error: { message: 'not found' } });
  }
}).listen(port, () => console.log(`glenda-api mock on http://localhost:${port}`));
