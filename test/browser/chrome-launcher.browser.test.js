// #243 INTEGRATION: the real Chrome launcher under simultaneous demand. As many synthetic test files as the runner
// starts at once (availableParallelism() - 1, node --test's default) each load three pages through dumpDom, under
// the real `test:browser` runner flags. Every page must finish, one Chrome serves them all, and none is left running.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runBrowserRunner } from '../helpers/browserRunner.js';

const PAGE = `<!DOCTYPE html><html><head><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter&display=swap"></head><body><p id="state">start</p><script>
  let ticks = 0;
  const timer = setInterval(() => { ticks++; if (ticks === 50) { clearInterval(timer); fetch('/data').then((r) => r.text()).then((t) => { document.body.dataset.loaded = t; }); } }, 40);
  setTimeout(() => { document.querySelector('#state').textContent = 'timers ran'; }, 3000);
  // public/index.html loads Google Fonts; virtual time waits for every pending fetch, so the internet must be refused.
  fetch('https://fonts.googleapis.com/css2?family=Inter').then(() => 'reached').catch(() => 'blocked').then((r) => { document.body.dataset.internet = r; });
</script></body></html>`;

test('243 integration (AC1/AC2/AC3): simultaneous test files share one Chrome, every page completes and no Chrome is left running', { timeout: 300000 }, async (t) => {
  assert.ok(process.env.QA_CHROME, 'Set QA_CHROME to Chromium or Chrome');
  const server = createServer((req, res) => {
    if (req.url === '/data') { res.setHeader('Content-Type', 'text/plain'); return res.end('synthetic-data'); }
    res.setHeader('Content-Type', 'text/html');
    res.end(PAGE);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/`;

  const dir = await mkdtemp(path.join(os.tmpdir(), 'vet-chrome-demand-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const helper = new URL('./chrome.js', import.meta.url).href;
  const filesAtOnce = Math.max(2, os.availableParallelism() - 1);
  const files = [];
  for (let i = 0; i < filesAtOnce; i++) {
    const file = path.join(dir, `demand-${i}.test.mjs`);
    await writeFile(file, `import test from 'node:test';
import assert from 'node:assert/strict';
import { dumpDom } from ${JSON.stringify(helper)};
for (let n = 0; n < 3; n++) test('file ${i} page ' + n, { timeout: 30000 }, async () => {
  const dom = await dumpDom(${JSON.stringify(url)}, { budget: 8000, timeout: 22000 });
  assert.match(dom, /data-loaded="synthetic-data"/);
  assert.match(dom, /<p id="state">timers ran<\\/p>/);
  assert.match(dom, /data-internet="blocked"/);
  assert.match(dom, /^<!DOCTYPE html>/);
});
`);
    files.push(file);
  }

  const run = await runBrowserRunner(t, files);
  const summary = `exit ${run.code}, ${run.pass} pass, ${run.fail} fail in ${run.ms} ms, ${run.launches.length} Chrome launches, load ${os.loadavg().map((l) => l.toFixed(1)).join(' ')}`;
  t.diagnostic(summary);
  assert.equal(run.fail, 0, `${summary}\n${run.output.slice(-4000)}`);
  assert.equal(run.pass, filesAtOnce * 3, summary);
  assert.equal(run.code, 0, summary);
  assert.equal(run.launches.length, 1, `one Chrome for ${filesAtOnce} files and ${filesAtOnce * 3} pages, not one per page: ${summary}`);
  assert.deepEqual(run.stillRunning, [], 'no Chrome is left running');
  assert.deepEqual(run.profilesLeft, [], 'the temporary profile is removed');
});

// Chrome starts helpers outside its process group (chrome_crashpad_handler, GoogleUpdater) that inherit its stdio. If
// the launcher keeps a pipe to Chrome's stderr, they hold the test runner open after Chrome is gone (seen: 20-300 s).
test('243 integration (AC3): a Chrome helper that outlives Chrome cannot keep the run alive', { timeout: 120000 }, async (t) => {
  assert.ok(process.env.QA_CHROME, 'Set QA_CHROME to Chromium or Chrome');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vet-chrome-helper-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const wrapper = path.join(dir, 'chrome-with-helper.sh');
  // A helper in its own session, like the updater: it keeps Chrome's stdin/stdout/stderr for 30 s.
  await writeFile(wrapper, `#!/bin/sh\nperl -e 'use POSIX; setsid(); sleep 30' &\nexec ${JSON.stringify(process.env.QA_CHROME)} "$@"\n`, { mode: 0o755 });
  const owner = `import { launchChrome, dumpDom } from ${JSON.stringify(new URL('./chrome.js', import.meta.url).href)};
const chrome = await launchChrome({ executable: ${JSON.stringify(wrapper)} });
process.env.VET_CHROME_WS = chrome.wsEndpoint;
const dom = await dumpDom('data:text/html,<p id=ok>ok</p>', { budget: 1000, timeout: 20000 });
if (!dom.includes('<p id="ok">ok</p>')) throw new Error('page did not load: ' + dom);
await chrome.close();
console.log('closed');
`;
  const started = Date.now();
  const child = spawn(process.execPath, ['--input-type=module', '-e', owner], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, VET_CHROME_WS: '' } });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const [code] = await once(child, 'exit');
  const ms = Date.now() - started;
  t.diagnostic(`owner exited ${code} after ${ms} ms`);
  assert.equal(code, 0, output);
  assert.match(output, /closed/);
  assert.ok(ms < 15000, `the process that launched Chrome exited ${ms} ms after starting; a helper holding Chrome's stdio must not delay it (it lives 30 s)`);
});
