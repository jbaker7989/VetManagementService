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
import { PROBE_MS, launchChrome, loadPage, pageDump } from '../helpers/chromePage.js';

async function pageServer(t, html, { pollDelayMs = 0, neededDelayMs = 0, onNeeded } = {}) {
  const hits = { poll: 0, needed: 0 };
  const server = createServer(async (req, res) => {
    if (req.url.startsWith('/poll')) { hits.poll++; await delay(pollDelayMs); res.setHeader('Content-Type', 'application/json'); return res.end('{}'); }
    if (req.url.startsWith('/needed')) { hits.needed++; onNeeded?.(); await delay(neededDelayMs); res.setHeader('Content-Type', 'application/json'); return res.end('{"value":"ready"}'); }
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

test('262 integration (AC1/AC2): real Chrome reads a done page at once while it keeps polling a slow server, after its pending request', { timeout: 60000 }, async (t) => {
  // Spending the 15 s budget would take at least 150 polls x 300 ms = 45 s of real time, past the 20 s limit.
  const server = await pageServer(t, POLLING_PAGE, { pollDelayMs: 300, neededDelayMs: 400 });
  const page = await loadPage(server.url, { budget: 15000, timeout: 20000, done: '[data-qa]' });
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
  // The limit here is the page's own (pageDump), on a Chrome that is already running, so a slow launch cannot use it up.
  const chrome = await launchChrome();
  t.after(() => chrome.close());
  const started = Date.now();
  await assert.rejects(pageDump(chrome.cdp, server.url, { budget: 15000, timeout: 4000, done: '[data-qa]' }),
    /within 4000 ms; stopped while running virtual time; waiting on requests still in flight: GET \/needed; page state: \{"readyState"/);
  assert.ok(Date.now() - started < 4000 + PROBE_MS + 500, 'reported within the limit plus the probe');
  assert.equal(server.hits.needed, 1, 'no retry');
});

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

test('262 integration (AC3): a caller abort or a Chrome crash mid-page fails at once and leaves no Chrome process or profile', { timeout: 30000 }, async (t) => {
  // Each one acts when the page's request reaches the server (the page is then running virtual time, paused on it).
  let onNeeded;
  const server = await pageServer(t, `<!doctype html><body><script>fetch('/needed');</script></body>`, { neededDelayMs: 20000, onNeeded: () => onNeeded?.() });
  const launched = [];
  const controller = new AbortController();
  onNeeded = () => controller.abort(new Error('phase deadline'));
  const started = Date.now();
  await assert.rejects(loadPage(server.url, { budget: 15000, timeout: 20000, done: '[data-qa]', signal: controller.signal, onLaunch: (chrome) => launched.push(chrome) }),
    /aborted while running virtual time: phase deadline/);
  assert.ok(Date.now() - started < 15000, 'abort plus bounded cleanup, well inside the 20 s limit');
  onNeeded = () => process.kill(launched[1].pid, 'SIGKILL');
  await assert.rejects(loadPage(server.url, { budget: 15000, timeout: 20000, done: '[data-qa]', onLaunch: (chrome) => launched.push(chrome) }),
    /Chrome closed the DevTools pipe while running virtual time/);
  assert.equal(launched.length, 2);
  for (const chrome of launched) {
    assert.equal(alive(chrome.pid), false, `Chrome ${chrome.pid} is gone`);
    assert.equal(existsSync(chrome.profile), false, 'profile removed');
  }
  assert.equal(server.hits.needed, 2, 'one load each, no retry');
});
