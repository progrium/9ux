// A /net for a hyper9 machine in a browser tab, where there are no sockets.
//
// hyper9 lets a page hand a machine MessagePorts that carry 9P, and its
// Linux layer opens sockets through whatever is mounted at /net. So this file
// is a tiny 9P2000 server whose tree looks like Plan 9's /net/tcp:
//
//   tcp/clone            open it to get a new conversation
//   tcp/N/ctl            "connect 10.0.2.2!80", sockopt, shutdown, ...
//   tcp/N/data           the byte stream
//   tcp/N/{local,remote,status}
//
// A conversation is not a real TCP connection. The bytes the guest writes
// are parsed as HTTP/1.1 requests, each request is handed to `handle`, which
// returns a fetch Response, and the response is written back as HTTP/1.1.
// The guest (Go's net/http here) thinks it is talking to a web server at
// 10.0.2.2:80; what it reaches is whatever `handle` decides, which for
// glenda.html is the glenda-api Worker's model endpoint and nothing else.
//
//   const { port1, port2 } = new MessageChannel();
//   serveNet(port1, { handle: (req, signal) => fetch(req.path, ...) });
//   createMachine({ ports: { net: port2 }, mounts: [..., { port: 'net', dst: '/net' }] });

const enc = new TextEncoder();
const dec = new TextDecoder();

const T = { version: 100, auth: 102, attach: 104, flush: 108, walk: 110, open: 112, create: 114, read: 116, write: 118, clunk: 120, remove: 122, stat: 124, wstat: 126 };
const Rerror = 107;
const QTDIR = 0x80;
const DMDIR = 0x80000000;
const MAX_MSIZE = 64 * 1024;
const MAX_HEAD = 64 * 1024;
const MAX_BODY = 4 * 1024 * 1024;
const MAX_CONVS = 16;

class Out {
  constructor() { this.parts = []; this.n = 0; }
  raw(b) { this.parts.push(b); this.n += b.length; return this; }
  u8(v) { return this.raw(Uint8Array.of(v & 0xff)); }
  u16(v) { return this.raw(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff)); }
  u32(v) { return this.raw(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff)); }
  u64(v) { return this.u32(v % 0x100000000).u32(Math.floor(v / 0x100000000)); }
  str(s) { const e = enc.encode(s); return this.u16(e.length).raw(e); }
  bytes() {
    const r = new Uint8Array(this.n);
    let o = 0;
    for (const p of this.parts) { r.set(p, o); o += p.length; }
    return r;
  }
  msg(type, tag) {
    const body = this.bytes();
    const r = new Uint8Array(body.length + 7);
    const v = new DataView(r.buffer);
    v.setUint32(0, r.length, true);
    r[4] = type;
    v.setUint16(5, tag, true);
    r.set(body, 7);
    return r;
  }
}

class In {
  constructor(b) { this.b = b; this.v = new DataView(b.buffer, b.byteOffset, b.byteLength); this.o = 0; }
  u8() { return this.b[this.o++]; }
  u16() { const x = this.v.getUint16(this.o, true); this.o += 2; return x; }
  u32() { const x = this.v.getUint32(this.o, true); this.o += 4; return x; }
  u64() { const lo = this.u32(), hi = this.u32(); return hi * 0x100000000 + lo; }
  str() { const n = this.u16(); const s = dec.decode(this.b.subarray(this.o, this.o + n)); this.o += n; return s; }
  take(n) { const s = this.b.subarray(this.o, this.o + n); this.o += n; return s; }
}

function concat(chunks) {
  let n = 0;
  for (const c of chunks) n += c.length;
  const r = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { r.set(c, o); o += c.length; }
  return r;
}

function indexOf(buf, pat, from = 0) {
  outer: for (let i = from; i <= buf.length - pat.length; i++) {
    for (let j = 0; j < pat.length; j++) if (buf[i + j] !== pat[j]) continue outer;
    return i;
  }
  return -1;
}

const CRLF = enc.encode('\r\n');
const CRLF2 = enc.encode('\r\n\r\n');

// Response headers that describe the transport fetch already undid, or that
// this bridge sets itself.
const DROP_RESPONSE_HEADERS = new Set(['content-length', 'content-encoding', 'transfer-encoding', 'connection', 'keep-alive', 'set-cookie']);

/** One conversation: an HTTP/1.1 server end whose requests go to `handle`. */
class Conv {
  constructor(id, srv) {
    this.id = id;
    this.srv = srv;
    this.remote = null;
    this.opens = 0;
    this.inbuf = new Uint8Array(0);
    this.out = [];
    this.outLen = 0;
    this.readers = [];
    this.eof = false;
    this.closed = false;
    this.busy = false;
    this.abort = null;
  }

  // The guest's side: reads of data wait for response bytes.
  read(tag, count) {
    this.readers.push({ tag, count });
    this.flush();
  }

  cancel(tag) {
    const i = this.readers.findIndex((r) => r.tag === tag);
    if (i >= 0) this.readers.splice(i, 1);
  }

  flush() {
    while (this.readers.length && (this.outLen > 0 || this.eof)) {
      const r = this.readers.shift();
      let chunk = new Uint8Array(0);
      if (this.outLen > 0) {
        const head = this.out[0];
        if (head.length <= r.count) { chunk = head; this.out.shift(); } else { chunk = head.subarray(0, r.count); this.out[0] = head.subarray(r.count); }
        this.outLen -= chunk.length;
      }
      this.srv.reply(new Out().u32(chunk.length).raw(chunk).msg(T.read + 1, r.tag));
    }
  }

  push(bytes) {
    if (this.closed || !bytes.length) return;
    this.out.push(bytes);
    this.outLen += bytes.length;
    this.flush();
  }

  end() {
    this.eof = true;
    this.flush();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.eof = true;
    this.abort?.abort();
    this.out = [];
    this.outLen = 0;
    this.flush();
    this.srv.convs.delete(this.id);
  }

  // The guest's writes: bytes of HTTP requests.
  write(bytes) {
    if (this.eof) return;
    this.inbuf = this.inbuf.length ? concat([this.inbuf, bytes]) : bytes.slice();
    this.pump();
  }

  /** The next whole request in inbuf, null if it isn't all there yet. */
  nextRequest() {
    const buf = this.inbuf;
    const end = indexOf(buf, CRLF2);
    if (end < 0) {
      if (buf.length > MAX_HEAD) throw new Error('request head too large');
      return null;
    }
    const lines = dec.decode(buf.subarray(0, end)).split('\r\n');
    const [method, target, version] = lines[0].split(' ');
    if (!method || !target || !/^HTTP\/1\.[01]$/.test(version ?? '')) throw new Error('not an HTTP/1.x request');
    const headers = {};
    for (const l of lines.slice(1)) {
      const i = l.indexOf(':');
      if (i > 0) headers[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim();
    }
    let o = end + 4;
    let body;
    if (/chunked/i.test(headers['transfer-encoding'] ?? '')) {
      const parts = [];
      let total = 0;
      for (;;) {
        const nl = indexOf(buf, CRLF, o);
        if (nl < 0) return null;
        const size = parseInt(dec.decode(buf.subarray(o, nl)).split(';')[0], 16);
        if (!Number.isFinite(size) || size < 0) throw new Error('bad chunk size');
        o = nl + 2;
        if (size === 0) {
          // Trailers, if any, up to the blank line.
          for (;;) {
            const e = indexOf(buf, CRLF, o);
            if (e < 0) return null;
            const blank = e === o;
            o = e + 2;
            if (blank) break;
          }
          break;
        }
        if (buf.length < o + size + 2) return null;
        parts.push(buf.subarray(o, o + size));
        total += size;
        if (total > MAX_BODY) throw new Error('request body too large');
        o += size + 2;
      }
      body = concat(parts);
    } else {
      const n = Number(headers['content-length'] ?? 0);
      if (!Number.isInteger(n) || n < 0) throw new Error('bad content-length');
      if (n > MAX_BODY) throw new Error('request body too large');
      if (buf.length < o + n) return null;
      body = buf.slice(o, o + n);
      o += n;
    }
    this.inbuf = buf.slice(o);
    let path = target;
    if (/^https?:\/\//i.test(target)) { const u = new URL(target); path = u.pathname + u.search; }
    return { method: method.toUpperCase(), path, headers, body, close: /close/i.test(headers.connection ?? '') || version === 'HTTP/1.0' };
  }

  async pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (!this.closed && !this.eof) {
        let req;
        try { req = this.nextRequest(); } catch (e) {
          this.respondText(400, String(e.message), true);
          break;
        }
        if (!req) break;
        await this.serve(req);
        if (req.close) { this.end(); break; }
      }
    } finally {
      this.busy = false;
    }
  }

  head(status, statusText, headers) {
    let s = `HTTP/1.1 ${status} ${statusText || 'OK'}\r\n`;
    for (const [k, v] of headers) s += `${k}: ${String(v).replace(/[\r\n]+/g, ' ')}\r\n`;
    this.push(enc.encode(s + '\r\n'));
  }

  respondText(status, text, close = false) {
    const body = enc.encode(text + '\n');
    this.head(status, 'Error', [['content-type', 'text/plain; charset=utf-8'], ['content-length', body.length], ...(close ? [['connection', 'close']] : [])]);
    this.push(body);
    if (close) this.end();
  }

  async serve(req) {
    this.abort = new AbortController();
    const signal = this.abort.signal;
    let res;
    try {
      res = await this.srv.handle(req, signal);
    } catch (e) {
      if (!this.closed) this.respondText(502, `the page could not reach its server: ${e?.message ?? e}`);
      return;
    }
    if (this.closed) { try { await res.body?.cancel(); } catch {} return; }
    const headers = [];
    res.headers.forEach((v, k) => { if (!DROP_RESPONSE_HEADERS.has(k.toLowerCase())) headers.push([k, v]); });
    if (req.close) headers.push(['connection', 'close']);
    const bodyless = req.method === 'HEAD' || res.status === 204 || res.status === 304 || !res.body;
    if (bodyless) {
      this.head(res.status, res.statusText, [...headers, ['content-length', 0]]);
      return;
    }
    this.head(res.status, res.statusText, [...headers, ['transfer-encoding', 'chunked']]);
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (this.closed) { try { await reader.cancel(); } catch {} return; }
        if (value?.length) this.push(concat([enc.encode(value.length.toString(16) + '\r\n'), value, CRLF]));
      }
    } catch {
      // The stream broke mid-body. Ending without the last chunk tells the
      // client so, as a dropped connection would.
      this.end();
      return;
    }
    this.push(enc.encode('0\r\n\r\n'));
  }
}

/**
 * Serves /net on `port` (a MessagePort from the page's MessageChannel).
 *
 *   handle(req, signal): req is { method, path, headers, body }, where
 *     headers is an object with lower-case names and body a Uint8Array;
 *     returns (a promise of) a fetch Response.
 *   allow(host, port): whether a conversation may connect there. The
 *     default is the one address this bridge answers, 10.0.2.2!80.
 *
 * Returns { close() }.
 */
export function serveNet(port, { handle, allow = (host, p) => host === '10.0.2.2' && p === 80, log = () => {}, trace = null } = {}) {
  if (typeof handle !== 'function') throw new Error('serveNet: handle is required');
  const fids = new Map();
  const srv = {
    convs: new Map(),
    handle,
    reply(u8) {
      const b = u8.buffer.byteLength === u8.length ? u8.buffer : u8.slice().buffer;
      try { port.postMessage(b, [b]); } catch {}
    },
  };
  let nextConv = 0;

  const ROOT = { t: 'root' }, PROTO = { t: 'tcp' }, CLONE = { t: 'clone' };
  const CONV_FILES = ['ctl', 'data', 'local', 'remote', 'status'];
  const isDir = (n) => n.t === 'root' || n.t === 'tcp' || n.t === 'conv';
  const nameOf = (n) => n.t === 'root' ? '/' : n.t === 'conv' ? String(n.c.id) : n.t;
  const pathOf = (n) => {
    if (n.t === 'root') return 1;
    if (n.t === 'tcp') return 2;
    if (n.t === 'clone') return 3;
    return 0x100 + n.c.id * 16 + (n.t === 'conv' ? 0 : 1 + CONV_FILES.indexOf(n.t));
  };
  const qid = (o, n) => o.u8(isDir(n) ? QTDIR : 0).u32(0).u64(pathOf(n));
  const now = () => Math.floor(Date.now() / 1000);
  const statOf = (n) => {
    const s = new Out();
    s.u16(0).u32(0);
    qid(s, n);
    s.u32(isDir(n) ? (DMDIR | 0o555) >>> 0 : 0o666).u32(now()).u32(now()).u64(0).str(nameOf(n)).str('net').str('net').str('net');
    const b = s.bytes();
    return new Out().u16(b.length).raw(b).bytes();
  };
  const children = (n) => {
    if (n.t === 'root') return [PROTO];
    if (n.t === 'tcp') return [CLONE, ...[...srv.convs.values()].map((c) => ({ t: 'conv', c }))];
    if (n.t === 'conv') return CONV_FILES.map((t) => ({ t, c: n.c }));
    return [];
  };
  const step = (n, name) => {
    if (name === '..') return n.t === 'root' || n.t === 'tcp' ? ROOT : n.t === 'conv' ? PROTO : n;
    if (n.t === 'root') return name === 'tcp' ? PROTO : null;
    if (n.t === 'tcp') {
      if (name === 'clone') return CLONE;
      const c = /^\d+$/.test(name) ? srv.convs.get(Number(name)) : null;
      return c ? { t: 'conv', c } : null;
    }
    if (n.t === 'conv') return CONV_FILES.includes(name) ? { t: name, c: n.c } : null;
    return null;
  };
  const text = (n) => {
    switch (n.t) {
      case 'ctl': return String(n.c.id);
      case 'local': return '10.0.2.15!49152\n';
      case 'remote': return n.c.remote ? `${n.c.remote.host}!${n.c.remote.port}\n` : '::!0\n';
      case 'status': return n.c.closed ? 'Closed\n' : n.c.remote ? 'Established\n' : 'Idle\n';
    }
    return '';
  };

  const ctl = (c, line) => {
    const [cmd, ...args] = line.trim().split(/\s+/);
    switch (cmd) {
      case 'connect':
      case 'nbconnect': {
        const m = /^(?:tcp!)?(.+)!(\d+)$/.exec(args[0] ?? '');
        if (!m) throw new Error('bad address');
        const host = m[1], p = Number(m[2]);
        if (!allow(host, p)) throw new Error('connection refused');
        c.remote = { host, port: p };
        log(`connect ${host}!${p}`);
        return;
      }
      case 'hangup':
        c.end();
        return;
      case 'announce':
      case 'bind':
        throw new Error('permission denied');
      default:
        // sockopt, shutdown, keepalive, and the rest: nothing to do.
        return;
    }
  };

  const release = (fid) => {
    const f = fids.get(fid);
    if (!f) return;
    fids.delete(fid);
    if (f.open && f.node.c) {
      f.node.c.opens -= 1;
      if (f.node.c.opens <= 0) f.node.c.close();
    }
  };

  // A port message carries one or more whole 9P messages: the kernel sends
  // some requests back to back (its walks for .fs/index and .fs/events at
  // mount, for one).
  const onMessage = (data) => {
    if (data === null) { close(); return; }
    const all = data instanceof ArrayBuffer ? new Uint8Array(data) : data instanceof Uint8Array ? data : null;
    if (!all) return;
    for (let o = 0; o + 7 <= all.length;) {
      const size = new DataView(all.buffer, all.byteOffset + o, 4).getUint32(0, true);
      if (size < 7 || o + size > all.length) break;
      onRequest(all.subarray(o, o + size));
      o += size;
    }
  };

  const onRequest = (b) => {
    const r = new In(b);
    r.u32();
    const type = r.u8(), tag = r.u16();
    trace?.(type, tag, b);
    const ok = (o = new Out()) => srv.reply(o.msg(type + 1, tag));
    const fail = (e) => srv.reply(new Out().str(String(e)).msg(Rerror, tag));
    try {
      switch (type) {
        case T.version: {
          const msize = Math.min(r.u32(), MAX_MSIZE);
          const version = r.str();
          for (const fid of [...fids.keys()]) release(fid);
          srv.msize = msize;
          return ok(new Out().u32(msize).str(version.startsWith('9P2000') ? '9P2000' : 'unknown'));
        }
        case T.auth:
          return fail('authentication not required');
        case T.attach: {
          const fid = r.u32();
          fids.set(fid, { node: ROOT, open: false });
          return ok(qid(new Out(), ROOT));
        }
        case T.flush: {
          const old = r.u16();
          for (const c of srv.convs.values()) c.cancel(old);
          return ok();
        }
        case T.walk: {
          const fid = r.u32(), newfid = r.u32(), n = r.u16();
          const f = fids.get(fid);
          if (!f) return fail('unknown fid');
          if (f.open) return fail('walk of an open fid');
          let node = f.node;
          const qids = [];
          for (let i = 0; i < n; i++) {
            const next = isDir(node) ? step(node, r.str()) : null;
            if (!next) {
              if (i === 0) return fail('file does not exist');
              break;
            }
            node = next;
            qids.push(node);
          }
          if (qids.length === n) fids.set(newfid, { node, open: false });
          const o = new Out().u16(qids.length);
          for (const q of qids) qid(o, q);
          return ok(o);
        }
        case T.open: {
          const fid = r.u32();
          const f = fids.get(fid);
          if (!f) return fail('unknown fid');
          if (f.open) return fail('fid is already open');
          if (f.node.t === 'clone') {
            if (srv.convs.size >= MAX_CONVS) return fail('no free conversations');
            const c = new Conv(nextConv++, srv);
            nextConv %= 4096;
            srv.convs.set(c.id, c);
            f.node = { t: 'ctl', c };
          }
          if (f.node.c?.closed) return fail('conversation is closed');
          f.open = true;
          if (f.node.c) f.node.c.opens += 1;
          return ok(qid(new Out(), f.node).u32(0));
        }
        case T.read: {
          const fid = r.u32(), offset = r.u64(), count = Math.min(r.u32(), (srv.msize ?? 8192) - 24);
          const f = fids.get(fid);
          if (!f || !f.open) return fail('fid is not open');
          const n = f.node;
          if (n.t === 'data') return n.c.read(tag, count);
          let bytes;
          if (isDir(n)) {
            // Whole entries only; a read starts where the last one ended.
            const parts = [];
            let o = 0, size = 0;
            for (const k of children(n)) {
              const s = statOf(k);
              if (o >= offset && size + s.length <= count) { parts.push(s); size += s.length; }
              o += s.length;
            }
            bytes = concat(parts);
          } else {
            const all = enc.encode(text(n));
            bytes = all.subarray(Math.min(offset, all.length), Math.min(offset + count, all.length));
          }
          return ok(new Out().u32(bytes.length).raw(bytes));
        }
        case T.write: {
          const fid = r.u32();
          r.u64();
          const count = r.u32();
          const bytes = r.take(count);
          const f = fids.get(fid);
          if (!f || !f.open) return fail('fid is not open');
          if (f.node.t === 'data') {
            if (!f.node.c.remote) return fail('not connected');
            f.node.c.write(bytes);
          } else if (f.node.t === 'ctl') ctl(f.node.c, dec.decode(bytes));
          else return fail('permission denied');
          return ok(new Out().u32(count));
        }
        case T.clunk:
          release(r.u32());
          return ok();
        case T.stat: {
          const f = fids.get(r.u32());
          if (!f) return fail('unknown fid');
          const s = statOf(f.node);
          return ok(new Out().u16(s.length).raw(s));
        }
        case T.wstat:
          return ok();
        case T.create:
        case T.remove:
          if (type === T.remove) release(r.u32());
          return fail('permission denied');
        default:
          return fail('unknown message');
      }
    } catch (e) {
      return fail(e?.message ?? e);
    }
  };

  function close() {
    for (const c of [...srv.convs.values()]) c.close();
    fids.clear();
    try { port.close(); } catch {}
  }

  // A browser's MessagePort and Node's both take onmessage; Node hands the
  // data straight to an 'message' listener, a browser wraps it in an event.
  port.onmessage = (e) => onMessage(e && typeof e === 'object' && 'data' in e && !(e instanceof ArrayBuffer) && !(e instanceof Uint8Array) ? e.data : e);
  port.start?.();
  return { close, convs: srv.convs };
}
