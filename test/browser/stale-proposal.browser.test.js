import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
const run = promisify(execFile);

async function browserFixture(t, harness) {
  assert.ok(process.env.QA_CHROME, 'Set QA_CHROME to Chromium or Chrome');
  const assets = Object.fromEntries(await Promise.all(['index.html', 'app.js', 'paging.js', 'agents.js', 'history.js', 'prescriptionHistory.js', 'rx.js'].map(async (name) => [name, await readFile(new URL(`../../public/${name}`, import.meta.url), 'utf8')])));
  const server = createServer((req, res) => {
    const name = req.url.slice(1);
    if (name.endsWith('.js')) { res.setHeader('Content-Type', 'text/javascript'); return res.end(assets[name]); }
    if (name === 'styles.css') { res.setHeader('Content-Type', 'text/css'); return res.end('[hidden]{display:none!important}'); }
    res.setHeader('Content-Type', 'text/html');
    res.end(assets['index.html'].replace('<script type="module" src="/app.js"></script>', `<script>${harness}</script><script type="module" src="/app.js"></script>`));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const profile = await mkdtemp(path.join(os.tmpdir(), 'vet-ask-rx-browser-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout } = await run(process.env.QA_CHROME, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--virtual-time-budget=8000', '--dump-dom', `http://127.0.0.1:${server.address().port}`], { timeout: 22000 });
  return stdout;
}

// #34: a 409 conflict from the approve route refreshes the queue and tells staff to review the current record.
test('stale proposal card: a conflicted approval shows the review-the-current-record message', { timeout: 30000 }, async (t) => {
  const dom = await browserFixture(t, `
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
  let decided = false;
  window.fetch = async (url) => {
    if (url === '/api/me') return reply({ role: 'staff', capabilities: {} });
    if (url === '/api/session') return reply({ sessionId: 's' });
    if (url.endsWith('/approve')) { decided = true; return reply({ error: 'This record changed since the proposal; review the current record. Nothing was saved.', code: 'conflict' }, 409); }
    if (url.startsWith('/api/actions')) return reply(decided ? [] : [{ id: 'stale', summary: 'Update visit (v-0001)', changes: [{ field: 'diagnosis', before: null, after: 'Proposed', appended: false, highRisk: false }] }]);
    if (url === '/api/rx/status') return reply({ enabled: false });
    return reply([]);
  };
  let clicked = false;
  const timer = setInterval(() => {
    const button = document.querySelector('.pending-action [data-decision="approve"]');
    if (!clicked && button && !button.disabled) { clicked = true; button.click(); return; }
    const status = document.getElementById('reviewStatus').textContent;
    if (clicked && !document.querySelector('.pending-action') && status === 'This record changed since the proposal; review the current record.') {
      document.body.dataset.conflict = 'passed'; clearInterval(timer);
    }
  }, 40);
  `);
  assert.match(dom, /data-conflict="passed"/);
});
