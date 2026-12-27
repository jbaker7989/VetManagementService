// #37 browser end-to-end: the real History UI over the real protected API and SQLite (behind a test-only
// same-origin relay carrying the cookie from the real OIDC code flow). Synthetic fixtures only.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createApp } from "../../server.js";
import { createTempStore } from "../helpers/app.js";
import { startOidcProvider } from "../helpers/oidc-provider.js";
import { call, clinicEnv, serve, signIn, seedAuditRows, systemActor } from "../helpers/audit-history.js";
const run = promisify(execFile);

async function fixture(t, { harness, rows = 130 }) {
  assert.ok(process.env.QA_CHROME, "Set QA_CHROME to the path of a Chromium or Chrome executable");
  const temp = await createTempStore({ patients: [{ id: "p-order", name: "Order Cat", species: "cat" }] });
  t.after(() => temp.close());
  const provider = await startOidcProvider({ subject: "oidc|admin-1" });
  t.after(() => provider.close());
  const running = await serve(createApp({ dataStore: temp.store, env: clinicEnv({ issuer: provider.issuer }), allowLoopbackOIDCForTests: true }));
  t.after(() => running.close());
  const headers = await signIn(running.base, provider);
  // Identical timestamps: only the audit sequence can order these.
  const now = new Date("2026-05-01T00:00:00.000Z");
  await seedAuditRows(temp, Array.from({ length: rows }, () => ({ input: { actor: systemActor(), action: "patient.update", outcome: "success", target: { type: "patient", id: "p-order" } }, now })));
  const assets = Object.fromEntries(await Promise.all(["index.html", "app.js", "paging.js", "agents.js", "history.js", "prescriptionHistory.js"].map(async (name) => [name, await readFile(new URL(`../../public/${name}`, import.meta.url), "utf8")])));
  const relay = createServer(async (req, res) => {
    if (req.url.startsWith("/api/")) {
      const response = await call(running.base, req.url, { headers: { ...headers, ...(req.method === "POST" ? { "Content-Type": "application/json" } : {}) }, method: req.method, ...(req.method === "POST" ? { body: {} } : {}) });
      res.writeHead(response.status, { "Content-Type": response.headers["content-type"] ?? "application/json" });
      return res.end(response.body);
    }
    if (req.url === "/styles.css") { res.writeHead(200, { "Content-Type": "text/css" }); return res.end("[hidden]{display:none!important}"); }
    const asset = assets[req.url.slice(1)];
    if (asset) { res.setHeader("Content-Type", "text/javascript"); return res.end(asset); }
    res.setHeader("Content-Type", "text/html");
    res.end(assets["index.html"].replace('<script type="module" src="/app.js"></script>', `<script>${harness}</script><script type="module" src="/app.js"></script>`));
  }).listen(0, "127.0.0.1");
  await once(relay, "listening");
  t.after(() => new Promise((resolve) => relay.close(resolve)));
  const profile = await mkdtemp(path.join(os.tmpdir(), "vet-history-order-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout } = await run(process.env.QA_CHROME, ["--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${profile}`, "--virtual-time-budget=15000", "--dump-dom", `http://127.0.0.1:${relay.address().port}`], { timeout: 30000 });
  return { dom: stdout, temp };
}

const COMMON = `
  const fail = (why) => { document.body.dataset.historyQa = 'failed:' + why; clearInterval(timer); };
  const rows = () => [...document.getElementById('historyRows').children].map((tr) => JSON.parse(tr.querySelector('pre').textContent).sequence);
  const strictly = (list, dir) => list.every((s, i) => i === 0 || (dir === 'desc' ? s < list[i - 1] : s > list[i - 1]));
  const toggle = () => document.getElementById('historyOrder');
  const more = () => document.getElementById('historyMore');
  const status = () => document.getElementById('historyStatus').textContent;
`;

test("Chromium History opens newest first, offers an accessible oldest-first toggle and resets paging on order or filter changes", { timeout: 45000 }, async (t) => {
  const { dom, temp } = await fixture(t, { harness: `
    const urls = [];
    const originalFetch = window.fetch.bind(window);
    window.fetch = (url, options) => { if (String(url).startsWith('/api/audit/')) urls.push(String(url)); return originalFetch(url, options); };
    let step = 0;
    let firstPage = [];
    const historyUrls = () => urls.filter((u) => u.startsWith('/api/audit/history'));
    const last = () => new URLSearchParams(historyUrls().at(-1).split('?')[1]);
    ${COMMON}
    const timer = setInterval(() => {
      const button = document.querySelector('[aria-label="History for patient Order Cat"]');
      if (step === 0 && button) { button.click(); step++; return; }
      if (step === 1 && rows().length === 100 && !status().includes('Loading')) {
        if (!toggle()) return fail('no toggle');
        if (toggle().getAttribute('aria-pressed') !== 'false' || toggle().type !== 'button') return fail('toggle state');
        if (last().get('order') !== 'desc') return fail('initial request is not explicitly desc: ' + historyUrls().at(-1));
        firstPage = rows();
        if (!strictly(firstPage, 'desc')) return fail('not newest first');
        if (!status().includes('newest first')) return fail('status ' + status());
        more().click(); step++; return;
      }
      if (step === 2 && rows().length > 100 && !status().includes('Loading')) {
        if (!strictly(rows(), 'desc')) return fail('load more broke order');
        if (!last().get('cursor') || last().get('order') !== 'desc') return fail('load more must page the same order');
        toggle().click();
        if (rows().length !== 0 || !more().hidden) return fail('toggle must reset paging immediately');
        step++; return;
      }
      if (step === 3 && rows().length === 100 && !status().includes('Loading')) {
        if (toggle().getAttribute('aria-pressed') !== 'true') return fail('pressed state');
        if (last().get('order') !== 'asc' || last().has('cursor')) return fail('oldest first restarts without a cursor');
        if (!strictly(rows(), 'asc') || rows()[0] >= firstPage.at(-1)) return fail('not oldest first');
        if (!status().includes('oldest first')) return fail('status ' + status());
        const form = document.getElementById('historyFilters');
        form.elements.action.value = 'patient.update';
        form.dispatchEvent(new Event('submit', { cancelable: true }));
        step++; return;
      }
      if (step === 4 && rows().length === 100 && !status().includes('Loading') && last().get('action') === 'patient.update') {
        if (last().get('order') !== 'asc' || last().has('cursor')) return fail('filters keep the chosen order and reset paging');
        if (!strictly(rows(), 'asc')) return fail('filtered oldest first');
        if (urls.some((u) => u.startsWith('/api/audit/export'))) return fail('unexpected export');
        toggle().click(); step++; return;
      }
      if (step === 5 && rows().length === 100 && !status().includes('Loading')) {
        if (last().get('order') !== 'desc' || toggle().getAttribute('aria-pressed') !== 'false' || !strictly(rows(), 'desc')) return fail('back to newest');
        document.body.dataset.historyQa = 'passed'; clearInterval(timer);
      }
    }, 80);
  ` });
  assert.equal((dom.match(/data-history-qa="([^"]*)"/) ?? [null, "no result"])[1], "passed");
  const reads = (await temp.store.listAuditEvents({ action: "audit_history_read", limit: 1000 })).filter((e) => e.actor.id === "admin-1");
  assert.ok(reads.length >= 5, "each History page read is self-audited");
});

test("Chromium History ignores stale completions, errors and loading updates from a previous order and cancels their fetches", { timeout: 45000 }, async (t) => {
  const { dom } = await fixture(t, { rows: 0, harness: `
    const originalFetch = window.fetch.bind(window);
    const pending = [];
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const item = (sequence) => ({ sequence, timestamp: '2026-05-01T00:00:00.000Z', executor: { type: 'system', id: 'seed' }, action: 'patient.update', target: { type: 'patient', id: 'p-order' }, outcome: 'success' });
    window.fetch = (url, options) => {
      if (!String(url).startsWith('/api/audit/history')) return originalFetch(url, options);
      return new Promise((resolve) => pending.push({ url: new URLSearchParams(String(url).split('?')[1]), signal: options?.signal, resolve }));
    };
    let step = 0;
    let wait = 0;
    ${COMMON}
    const timer = setInterval(() => {
      const button = document.querySelector('[aria-label="History for patient Order Cat"]');
      if (step === 0 && button) { button.click(); step++; return; }
      if (step === 1 && pending.length === 1) {
        if (pending[0].url.get('order') !== 'desc') return fail('A not desc');
        toggle().click(); step++; return;
      }
      if (step === 2 && pending.length === 2) {
        if (pending[1].url.get('order') !== 'asc') return fail('B not asc');
        if (!pending[0].signal?.aborted) return fail('A was not cancelled');
        pending[0].resolve(reply({ error: 'Service temporarily unavailable' }, 503)); // stale error
        step++; return;
      }
      if (step === 3 && ++wait > 3) {
        if (status() !== 'Loading history…') return fail('stale error replaced loading: ' + status());
        if (!more().disabled && !more().hidden) return fail('stale finally re-enabled Load more');
        pending[1].resolve(reply({ items: [item(1)], page: { nextCursor: 'next-b' } }));
        step++; return;
      }
      if (step === 4 && rows().length === 1 && !more().hidden && !more().disabled) {
        if (rows()[0] !== 1 || !status().includes('oldest first')) return fail('B result');
        more().click(); step++; return;
      }
      if (step === 5 && pending.length === 3) {
        if (pending[2].url.get('cursor') !== 'next-b' || pending[2].url.get('order') !== 'asc') return fail('C paging');
        toggle().click(); step++; return;
      }
      if (step === 6 && pending.length === 4) {
        if (!pending[2].signal?.aborted) return fail('C was not cancelled');
        if (pending[3].url.get('order') !== 'desc' || pending[3].url.has('cursor')) return fail('D must restart newest first');
        pending[2].resolve(reply({ items: [item(2)], page: { nextCursor: 'stale-c' } })); // stale success
        wait = 0; step++; return;
      }
      if (step === 7 && ++wait > 3) {
        if (rows().length !== 0) return fail('stale page appended: ' + rows());
        if (status() !== 'Loading history…' || (!more().hidden && !more().disabled)) return fail('stale page changed loading state');
        pending[3].resolve(reply({ items: [item(9)], page: { nextCursor: null } }));
        step++; return;
      }
      if (step === 8 && rows().length === 1 && !status().includes('Loading')) {
        if (rows()[0] !== 9 || !more().hidden || !status().includes('newest first')) return fail('D result');
        document.body.dataset.historyQa = 'passed'; clearInterval(timer);
      }
    }, 80);
  ` });
  assert.equal((dom.match(/data-history-qa="([^"]*)"/) ?? [null, "no result"])[1], "passed");
});
