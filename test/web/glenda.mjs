// The Glenda page (site/glenda.html) in Chromium, with the mock model
// (glenda/worker/mock-server.mjs) as its API: serves the site with the
// built demo directory at demo/, starts the page, waits for the session
// to say it's ready (Glenda's window is up), then types a request into
// her window that the mock answers with an rc tool call, which opens
// the Applications volume, starts the To Do app with uxkit, and lists
// the windows. The tool's result, which the mock server logs, has to
// show the To Do app's window.
//
//     node test/web/glenda.mjs DEMO-DIR [SCREENSHOT.png]
//
// Needs Playwright with Chromium, and Node for the mock.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const top = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const demo = path.resolve(process.argv[2] ?? '.local/web/demo');
const shot = process.argv[3];
const types = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const server = createServer(async (req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const p = u.startsWith('/demo/') ? path.join(demo, u.slice(6)) : path.join(top, 'site', u);
  try {
    const body = await readFile(p);
    res.writeHead(200, { 'content-type': types[path.extname(p)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

// The mock API, on a port of its own.
const apiPort = 18000 + Math.floor(Math.random() * 1000);
const mock = spawn(process.execPath, [path.join(top, 'glenda/worker/mock-server.mjs'), String(apiPort)], { stdio: ['ignore', 'pipe', 'inherit'] });
let mockLog = '';
mock.stdout.on('data', (b) => { mockLog += b; });
await new Promise((r) => setTimeout(r, 500));

const browser = await chromium.launch();
let failed = false;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${server.address().port}/glenda.html?autostart&api=http://127.0.0.1:${apiPort}`);
  const lines = () => page.evaluate(() => globalThis.__demo?.consoleLines.join('\n') ?? '(the page script did not run)');
  const step = async (name, f) => {
    const t0 = Date.now();
    try {
      await f();
    } catch (e) {
      throw new Error(`${name}: ${e.message}\nstatus: ${await page.locator('#status').textContent()}\nconsole:\n${await lines()}\nmock:\n${mockLog}\nerrors: ${errors.join('\n')}`);
    }
    console.log(`ok: ${name} (${Date.now() - t0} ms)`);
  };

  await step('the session starts, with Glenda', () => page.waitForFunction(() => document.getElementById('cover').hidden, null, { timeout: 240_000 }));
  await step('Glenda answers, and her rc tool drives the desktop', async () => {
    // Her window is the current one, so typing reaches her once she's
    // at her prompt.
    await page.waitForTimeout(8000);
    await page.keyboard.type('mock-desktop\n', { delay: 30 });
    const deadline = Date.now() + 180_000;
    while (!/tool result: .*app=todo-/.test(mockLog)) {
      if (Date.now() > deadline) { if (shot) await page.screenshot({ path: shot }); throw new Error('no To Do window in the tool result'); }
      await page.waitForTimeout(1000);
    }
  });
  await page.waitForTimeout(3000);
  if (errors.length) throw new Error(`page errors:\n${errors.join('\n')}`);
  if (shot) await page.screenshot({ path: shot });
} catch (e) {
  console.error(`FAIL: ${e.message}`);
  failed = true;
} finally {
  await browser.close();
  server.close();
  mock.kill();
}
process.exit(failed ? 1 : 0);
