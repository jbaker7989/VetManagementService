// #262 integration: the page runner (test/helpers/chromePage.js) against real headless Chrome and a local server whose
// delays the test controls. The page's work is done early, but it keeps polling like public/app.js does, so each
// poll pauses virtual time for a real round trip and spending the whole budget costs real time the page does not need.
// Synthetic pages only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { loadPage } from '../helpers/chromePage.js';

async function pageServer(t, html, { pollDelayMs = 0, neededDelayMs = 0 } = {}) {
  const hits = { poll: 0, needed: 0 };
  const server = createServer(async (req, res) => {
    if (req.url.startsWith('/poll')) { hits.poll++; await delay(pollDelayMs); res.setHeader('Content-Type', 'application/json'); return res.end('{}'); }
    if (req.url.startsWith('/needed')) { hits.needed++; await delay(neededDelayMs); res.setHeader('Content-Type', 'application/json'); return res.end('{"value":"ready"}'); }
    res.setHeader('Content-Type', 'text/html');
    res.end(html);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  return { url: `http://127.0.0.1:${server.address().port}/`, hits };
}

// Polls every 100 virtual ms for ever; the result waits on one slow, genuinely pending request.
const POLLING_PAGE = `<!doctype html><body><script>
  setInterval(() => fetch('/poll'), 100);
  fetch('/needed').then((r) => r.json()).then((body) => { document.body.dataset.qa = body.value === 'ready' ? 'passed' : 'failed'; });
</script></body>`;

test('262 integration (AC1/AC2): real Chrome reads a done page at once while it keeps polling a slow server, after its pending request', { timeout: 30000 }, async (t) => {
  // Spending the 15 s budget would take at least 150 polls x 150 ms = 22.5 s of real time, past the 8 s limit.
  const server = await pageServer(t, POLLING_PAGE, { pollDelayMs: 150, neededDelayMs: 400 });
  const page = await loadPage(server.url, { budget: 15000, timeout: 8000, done: '[data-qa]' });
  assert.equal(page.finishedBy, 'done');
  assert.match(page.dom, /data-qa="passed"/, 'the genuinely pending request completed before the DOM was read');
  assert.equal(server.hits.needed, 1, 'loaded once, no retry');
  assert.ok(server.hits.poll < 20, `read after ${server.hits.poll} polls, not after spending the budget`);
});

test('262 integration (AC3): real Chrome still reads an idle page with no done state when its budget is spent', { timeout: 30000 }, async (t) => {
  const server = await pageServer(t, `<!doctype html><body><script>setTimeout(() => { document.body.dataset.late = 'seen'; }, 5000);</script></body>`);
  const page = await loadPage(server.url, { budget: 15000, timeout: 8000 });
  assert.equal(page.finishedBy, 'budget');
  assert.match(page.dom, /data-late="seen"/, 'virtual time still runs a late timer inside the budget');
});

test('262 integration (AC3): real Chrome fails once at the limit, with the request still in flight, when the done state never comes', { timeout: 30000 }, async (t) => {
  const server = await pageServer(t, `<!doctype html><body><script>fetch('/needed');</script></body>`, { neededDelayMs: 5000 });
  const started = Date.now();
  await assert.rejects(loadPage(server.url, { budget: 15000, timeout: 1500, done: '[data-qa]' }), /within \d+ ms; stopped while running virtual time; waiting on requests still in flight: GET \/needed/);
  assert.ok(Date.now() - started < 4000, 'bounded by the limit');
  assert.equal(server.hits.needed, 1, 'no retry');
});

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

test('262 integration (AC3): a caller abort or a Chrome crash mid-page fails at once and leaves no Chrome process or profile', { timeout: 30000 }, async (t) => {
  const server = await pageServer(t, `<!doctype html><body><script>fetch('/needed');</script></body>`, { neededDelayMs: 20000 });
  const launched = [];
  const controller = new AbortController();
  const aborted = loadPage(server.url, { budget: 15000, timeout: 20000, done: '[data-qa]', signal: controller.signal, onLaunch: (chrome) => launched.push(chrome) });
  setTimeout(() => controller.abort(new Error('phase deadline')), 1500);
  const started = Date.now();
  await assert.rejects(aborted, /aborted while (loading the page|running virtual time): phase deadline/);
  assert.ok(Date.now() - started < 8000, 'abort plus bounded cleanup');
  const crashed = loadPage(server.url, { budget: 15000, timeout: 20000, done: '[data-qa]', onLaunch: (chrome) => { launched.push(chrome); setTimeout(() => process.kill(chrome.pid, 'SIGKILL'), 1500); } });
  await assert.rejects(crashed, /Chrome closed the DevTools pipe while/);
  assert.equal(launched.length, 2);
  for (const chrome of launched) {
    assert.equal(alive(chrome.pid), false, `Chrome ${chrome.pid} is gone`);
    assert.equal(existsSync(chrome.profile), false, 'profile removed');
  }
  assert.equal(server.hits.needed, 2, 'one load each, no retry');
});
