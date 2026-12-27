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

// Browser uses real UI and real protected APIs/SQLite behind a test-only same-origin relay.
// The relay supplies the cookie obtained through the real OIDC code flow, avoiding fake capabilities.
async function fixture(t, { subject = "oidc|admin-1", harness, rows = 102 } = {}) {
  assert.ok(process.env.QA_CHROME, "Set QA_CHROME to the path of a Chromium or Chrome executable");
  const temp = await createTempStore({ patients: [{ id: "p-browser", name: "History Cat", species: "cat" }], visits: [{ id: "v-closed", patientId: "p-browser", status: "closed", reasonForVisit: "Prior visit" }] });
  t.after(() => temp.close());
  const provider = await startOidcProvider({ subject });
  t.after(() => provider.close());
  const running = await serve(createApp({ dataStore: temp.store, env: clinicEnv({ issuer: provider.issuer }), allowLoopbackOIDCForTests: true }));
  t.after(() => running.close());
  const headers = await signIn(running.base, provider);
  await seedAuditRows(temp, Array.from({ length: rows }, (_, i) => ({ input: { actor: systemActor(), action: "patient.update", outcome: "success", target: { type: "patient", id: "p-browser" } } })));
  await seedAuditRows(temp, [{ input: { actor: systemActor("south"), action: "patient.update", outcome: "success", target: { type: "patient", id: "p-south" } }, boundClinicId: "south" }]);
  const assets = Object.fromEntries(await Promise.all(["index.html", "app.js", "paging.js", "agents.js", "history.js", "prescriptionHistory.js"].map(async (name) => [name, await readFile(new URL(`../../public/${name}`, import.meta.url), "utf8")])));
  const relay = createServer(async (req, res) => {
    if (req.url.startsWith("/api/")) {
      const response = await call(running.base, req.url, { headers: { ...headers, ...(req.method === "POST" ? { "Content-Type": "application/json" } : {}) }, method: req.method, ...(req.method === "POST" ? { body: {} } : {}) });
      res.writeHead(response.status, { "Content-Type": response.headers["content-type"] ?? "application/json", ...(response.headers['x-next-offset'] ? { 'X-Next-Offset': response.headers['x-next-offset'] } : {}) });
      return res.end(response.body);
    }
    if (req.url === "/styles.css") { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end('[hidden]{display:none!important}'); }
    const asset = assets[req.url.slice(1)];
    if (asset) { res.setHeader('Content-Type', 'text/javascript'); return res.end(asset); }
    res.setHeader('Content-Type', 'text/html');
    res.end(assets['index.html'].replace('<script type="module" src="/app.js"></script>', `<script>${harness}</script><script type="module" src="/app.js"></script>`));
  }).listen(0, '127.0.0.1');
  await once(relay, 'listening');
  t.after(() => new Promise((resolve) => relay.close(resolve)));
  const profile = await mkdtemp(path.join(os.tmpdir(), 'vet-history-browser-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout } = await run(process.env.QA_CHROME, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--virtual-time-budget=12000', '--dump-dom', `http://127.0.0.1:${relay.address().port}`], { timeout: 25000 });
  return { dom: stdout, temp };
}

test("Chromium admin opens patient and closed-visit history, filters, pages 100 rows, exports CSV/JSON and cannot see another clinic", { timeout: 35000 }, async (t) => {
  const { dom, temp } = await fixture(t, { harness: `
    let step = 0;
    const downloads = [];
    const blobs = [];
    URL.createObjectURL = (blob) => { blobs.push(blob); return 'blob:fixture'; };
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = function() { downloads.push(this.download); };
    const timer = setInterval(async () => {
      const form = document.getElementById('historyFilters');
      const status = document.getElementById('historyStatus');
      const body = document.getElementById('historyRows');
      const submit = () => form.dispatchEvent(new Event('submit', { cancelable: true }));
      if (step === 0 && document.querySelector('.history-btn')) {
        if (!document.querySelector('[aria-label="History for visit v-closed"]')) return;
        document.querySelector('[aria-label="History for patient History Cat"]').click(); step++;
      } else if (step === 1 && body.children.length === 100) {
        if (form.elements.recordId.value !== 'p-browser') return;
        form.elements.action.value = 'patient.update';
        form.elements.actorId.value = 'seed';
        form.elements.outcome.value = 'success';
        form.elements.from.value = '2020-01-01T00:00';
        form.elements.to.value = '2099-01-01T00:00';
        submit(); step++;
      } else if (step === 2 && body.children.length === 100 && !document.getElementById('historyMore').disabled) {
        document.getElementById('historyMore').click(); step++;
      } else if (step === 3 && body.children.length === 102) {
        if (!document.getElementById('historyMore').hidden) return;
        document.querySelector('[data-history-format=csv]').click(); step++;
      } else if (step === 4 && downloads.length === 1) {
        document.querySelector('[data-history-format=json]').click(); step++;
      } else if (step === 5 && downloads.length === 2) {
        step++;
        const json = JSON.parse(await blobs[1].text());
        const csv = await blobs[0].text();
        if (json.count !== 102 || json.events.some(e => e.clinicId !== 'north') || !csv.includes('patient.update')) return;
        const foreignClinic = await fetch('/api/audit/history?clinicId=south');
        if (foreignClinic.status !== 400) return;
        form.elements.recordId.value = 'p-south'; submit();
      } else if (step === 6 && status.textContent === 'No matching events.') {
        if (body.children.length !== 0) return;
        document.querySelector('[aria-label="History for visit v-closed"]').click(); step++;
      } else if (step === 7 && form.elements.recordId.value === 'v-closed' && !status.textContent.includes('Loading')) {
        document.body.dataset.historyQa = 'passed'; clearInterval(timer);
      }
    }, 80);
  ` });
  assert.match(dom, /data-history-qa="passed"/);
  const events = await temp.store.listAuditEvents({ limit: 1000 });
  assert.ok(events.some(e => e.action === 'audit_history_read' && e.actor.id === 'admin-1'));
  assert.ok(events.some(e => e.action === 'request_rejected' && e.metadata.status === 400 && e.actor.id === 'admin-1'));
  assert.deepEqual(events.filter(e => e.action === 'audit_history_export').map(e => e.metadata.format), ['csv', 'json']);
});

test("Chromium unauthorized staff have no History entry and direct history denial is audited", { timeout: 35000 }, async (t) => {
  const { dom, temp } = await fixture(t, { subject: 'oidc|vet-1', rows: 0, harness: `
    let checked = false;
    const timer = setInterval(async () => {
      if (checked || !document.querySelector('.patient-row')) return;
      checked = true;
      const res = await fetch('/api/audit/history');
      const me = await (await fetch('/api/me')).json();
      if (res.status === 403 && !me.capabilities.auditRead && !document.querySelector('.history-btn') && document.getElementById('historyPanel').hidden) {
        document.body.dataset.historyQa = 'passed'; clearInterval(timer);
      }
    }, 80);
  ` });
  assert.match(dom, /data-history-qa="passed"/);
  assert.ok((await temp.store.listAuditEvents({ limit: 1000 })).some(e => e.action === 'audit_history_read' && e.outcome === 'denied' && e.actor.id === 'vet-1'));
});

test("Chromium history escapes projected events, ignores stale pages and shows denial, unavailable and export refusal messages", { timeout: 35000 }, async (t) => {
  const { dom } = await fixture(t, { rows: 0, harness: `
    const originalFetch = window.fetch.bind(window);
    let mode = 'wait';
    let release;
    let step = 0;
    let downloads = 0;
    HTMLAnchorElement.prototype.click = () => { downloads++; };
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
    window.fetch = async (url, options) => {
      if (url.startsWith('/api/audit/history')) {
        if (mode === 'wait') return await new Promise(resolve => { release = resolve; });
        if (mode === 'escape') return reply({ items: [{ timestamp: '<img src=x onerror=alert(1)>', executor: { type: 'system', id: '<svg onload=alert(1)>' }, action: 'patient.update', target: { type: 'patient', id: '<record>' }, outcome: 'success' }], page: { nextCursor: null } });
        if (mode === 'denied') return reply({ error: 'Audit permission required' }, 403);
        return reply({ error: 'Service temporarily unavailable' }, 503);
      }
      if (url.startsWith('/api/audit/export')) return reply({ error: 'Export window is too large; narrow the date range' }, 413);
      return originalFetch(url, options);
    };
    const timer = setInterval(() => {
      const form = document.getElementById('historyFilters');
      const body = document.getElementById('historyRows');
      const status = document.getElementById('historyStatus');
      const submit = () => form.dispatchEvent(new Event('submit', { cancelable: true }));
      if (step === 0 && document.querySelector('.history-btn')) {
        document.querySelector('.history-btn').click(); step++;
      } else if (step === 1 && release) {
        mode = 'escape'; submit(); step++;
      } else if (step === 2 && body.children.length === 1) {
        if (body.querySelector('img') || body.querySelector('script') || body.querySelector('svg') || !body.textContent.includes('<record>')) return;
        release(reply({ items: [], page: { nextCursor: 'stale' } })); step++;
      } else if (step === 3 && body.children.length === 1 && document.getElementById('historyMore').hidden) {
        document.querySelector('[data-history-format=json]').click(); step++;
      } else if (step === 4 && status.textContent.includes('Export window is too large')) {
        if (downloads !== 0) return;
        mode = 'denied'; submit(); step++;
      } else if (step === 5 && status.textContent === "You don't have permission to view history") {
        mode = 'unavailable'; submit(); step++;
      } else if (step === 6 && status.textContent === 'Service temporarily unavailable') {
        document.body.dataset.historyQa = 'passed'; clearInterval(timer);
      }
    }, 80);
  ` });
  assert.match(dom, /data-history-qa="passed"/);
});
