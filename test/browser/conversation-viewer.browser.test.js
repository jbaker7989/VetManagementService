// #37 browser end-to-end: the real History UI over the real protected API and SQLite (behind a test-only
// same-origin relay carrying the cookie from the real OIDC code flow). Synthetic fixtures only.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from 'node:sqlite';
import { AUTHORITY_FILE } from '../../lib/store.js';
import { createApp } from "../../server.js";
import { createTempStore } from "../helpers/app.js";
import { startOidcProvider } from "../helpers/oidc-provider.js";
import { call, clinicEnv, serve, signIn, seedAuditRows, systemActor } from "../helpers/audit-history.js";
import { loadPage } from "../helpers/chromePage.js";

// #262: the app's own background polls (the review queue every 1.5 s, the provider status every 15 s). A test's
// result never waits on them.
const BACKGROUND_POLL = /^\/api\/(actions|agents\/status)(\?|$)/;

async function fixture(t, { harness, rows = 0, broken = false, subject = "oidc|admin-1", hops = false, pollDelayMs = 0 }) {
  assert.ok(process.env.QA_CHROME, "Set QA_CHROME to the path of a Chromium or Chrome executable");
  const temp = await createTempStore({ patients: [{ id: "p-order", name: "Order Cat", species: "cat" }] });
  t.after(() => temp.close());
  const provider = await startOidcProvider({ subject });
  t.after(() => provider.close());
  const running = await serve(createApp({ dataStore: temp.store, env: clinicEnv({ issuer: provider.issuer }), allowLoopbackOIDCForTests: true }));
  t.after(() => running.close());
  const headers = await signIn(running.base, provider);
  const actor = { type: 'system', id: 'fixture', role: 'service', clinicId: null };
  const initiator = { type: 'staff', id: 'vet-1', role: 'veterinarian', clinicId: null };
  if (hops) { // #56: a legacy row, then a depth-1 hop with a depth-2 child hop and its reply.
    const service = { type: 'system', id: 'agent-workflow', role: 'service', clinicId: null };
    const hop = (fields) => temp.store.appendAgentMessage({ conversationId: 'c-hops', initiator: service, runId: 'run-hops', ...fields }, { actor });
    await hop({ fromAgent: 'ask-rx', toAgent: 'rx-recommendation', kind: 'request', content: 'Legacy row', initiator });
    const root = await hop({ fromAgent: 'workflow', toAgent: 'visit-summary', kind: 'request', content: 'Root hop', depth: 1 });
    const child = await hop({ fromAgent: 'visit-summary', toAgent: 'bill-draft', kind: 'request', content: 'Child hop', depth: 2, parentMessageId: root.messageId });
    await hop({ fromAgent: 'bill-draft', toAgent: 'visit-summary', kind: 'response', content: 'Child reply', depth: 2, parentMessageId: child.messageId });
  } else {
    await temp.store.appendAgentMessage({ conversationId: 'c-browser', fromAgent: 'clinic', toAgent: 'rx-recommendation', kind: 'request', initiator, content: 'Consultation request from the clinic agent.\nRequested by: veterinarian vet-1\nPatient id: p-order\nVisit id: v-order\n<script>window.xssExecuted=true</script>' }, { actor });
    for (const kind of ['response', 'validation', 'error']) await temp.store.appendAgentMessage({ conversationId: 'c-browser', fromAgent: 'rx-recommendation', toAgent: 'clinic', kind, initiator, content: kind === 'validation' ? '{"errors":[]}' : 'Synthetic ' + kind }, { actor });
  }
  if (broken) {
    const db = new DatabaseSync(path.join(path.dirname(temp.patientsPath), AUTHORITY_FILE));
    db.exec("DROP TRIGGER agent_messages_no_update; UPDATE agent_messages SET content='synthetic changed content' WHERE seq=2");
    db.close();
  }
  // Identical timestamps: only the audit sequence can order these.
  const now = new Date("2026-05-01T00:00:00.000Z");
  await seedAuditRows(temp, Array.from({ length: rows }, () => ({ input: { actor: systemActor(), action: "patient.update", outcome: "success", target: { type: "patient", id: "p-order" } }, now })));
  const assets = Object.fromEntries(await Promise.all(["index.html", "app.js", "paging.js", "agents.js", "history.js", "prescriptionHistory.js"].map(async (name) => [name, await readFile(new URL(`../../public/${name}`, import.meta.url), "utf8")])));
  const polls = [];
  const relay = createServer(async (req, res) => {
    if (req.url.startsWith("/api/")) {
      if (BACKGROUND_POLL.test(req.url)) { polls.push(req.url.split("?")[0]); if (pollDelayMs) await delay(pollDelayMs); }
      // #262: a page read at its done state can leave a (delayed) poll behind after the app server has closed.
      const response = await call(running.base, req.url, { headers: { ...headers, ...(req.method === "POST" ? { "Content-Type": "application/json" } : {}) }, method: req.method, ...(req.method === "POST" ? { body: {} } : {}) })
        .catch(() => ({ status: 502, headers: {}, body: "{}" }));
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
  const page = await loadPage(`http://127.0.0.1:${relay.address().port}/`, { budget: 15000, timeout: 30000, done: "[data-conversation-qa]" });
  return { dom: page.dom, temp, page, polls: polls.length };
}

test('Chromium admin History conversation tab renders messages as text with hashes and chain status', { timeout: 45000 }, async (t) => {
  const { dom } = await fixture(t, { harness: `
    let step = 0;
    const timer = setInterval(() => {
      const history = document.querySelector('[aria-label="History for patient Order Cat"]');
      if (step === 0 && history) { history.click(); step++; }
      const tab = document.getElementById('conversationTab');
      if (step === 1 && tab && !tab.hidden) { tab.click(); step++; }
      const open = document.querySelector('[data-conversation-id]');
      if (step === 2 && open) { open.click(); step++; }
      const detail = document.getElementById('conversationMessages');
      if (step === 3 && detail?.textContent.includes('<script>')) {
        document.body.dataset.conversationQa = !window.xssExecuted && !detail.querySelector('script') && detail.textContent.includes('Hash:') && detail.textContent.includes('validation') && detail.children.length === 4 && document.getElementById('conversationChain').textContent.includes('intact') ? 'passed' : 'failed';
        clearInterval(timer);
      }
    }, 80);
  ` });
  assert.equal((dom.match(/data-conversation-qa="([^"]*)"/) ?? [null, 'no result'])[1], 'passed');
});

test('Chromium shows first broken chain row and repeated conversation reads create one alert', { timeout: 45000 }, async (t) => {
  const { dom, temp } = await fixture(t, { broken: true, harness: `
    let step = 0;
    const timer = setInterval(() => {
      const history = document.querySelector('[aria-label="History for patient Order Cat"]');
      if (step === 0 && history) { history.click(); step++; }
      const tab = document.getElementById('conversationTab');
      if (step === 1 && tab && !tab.hidden) { tab.click(); step++; }
      const open = document.querySelector('[data-conversation-id]');
      if (step === 2 && open) { open.click(); step++; }
      if (step === 3 && document.getElementById('conversationMessages')?.children.length === 4) {
        const banner = document.getElementById('conversationChain');
        document.body.dataset.conversationQa = banner.textContent.includes('broken at row 2') && banner.getAttribute('role') === 'alert' ? 'passed' : 'failed'; clearInterval(timer);
      }
    }, 80);
  ` });
  assert.equal((dom.match(/data-conversation-qa="([^"]*)"/) ?? [null, 'no result'])[1], 'passed');
  assert.equal((await temp.store.listAuditEvents({ action: 'agent_messages.chain_broken' })).length, 1);
});

test('Chromium veterinarian cannot open the admin conversation tab', { timeout: 45000 }, async (t) => {
  const { dom } = await fixture(t, { subject: 'oidc|vet-1', harness: `
    const timer = setInterval(() => {
      if (document.querySelector('.patient-row')) {
        const tab = document.getElementById('conversationTab');
        document.body.dataset.conversationQa = tab?.hidden && !document.querySelector('[aria-label="History for patient Order Cat"]') ? 'passed' : 'failed'; clearInterval(timer);
      }
    }, 80);
  ` });
  assert.equal((dom.match(/data-conversation-qa="([^"]*)"/) ?? [null, 'no result'])[1], 'passed');
});

test('Chromium conversation view shows the #56 hop tree by depth and parent, with legacy rows at the top level', { timeout: 45000 }, async (t) => {
  const { dom } = await fixture(t, { hops: true, harness: `
    let step = 0;
    const timer = setInterval(() => {
      const history = document.querySelector('[aria-label="History for patient Order Cat"]');
      if (step === 0 && history) { history.click(); step++; }
      const tab = document.getElementById('conversationTab');
      if (step === 1 && tab && !tab.hidden) { tab.click(); step++; }
      const open = document.querySelector('[data-conversation-id]');
      if (step === 2 && open) { open.click(); step++; }
      const detail = document.getElementById('conversationMessages');
      if (step === 3 && detail?.children.length === 4) {
        const [legacy, root, child, reply] = [...detail.children];
        const depths = [legacy, root, child, reply].map((row) => row.dataset.depth ?? 'none').join(',');
        const rootId = root.dataset.messageId;
        const ok = depths === 'none,1,2,2' && !legacy.textContent.includes('Hop depth') && root.textContent.includes('Hop depth 1')
          && child.textContent.includes('Hop depth 2') && child.textContent.includes('Parent message: ' + rootId)
          && reply.textContent.includes('Parent message: ' + child.dataset.messageId) && child.classList.contains('hop-depth-2');
        document.body.dataset.conversationQa = ok ? 'passed' : 'failed:' + depths;
        clearInterval(timer);
      }
    }, 80);
  ` });
  assert.equal((dom.match(/data-conversation-qa="([^"]*)"/) ?? [null, 'no result'])[1], 'passed');
});

// #262 e2e: the admin conversation page through its normal fixture entry point, with the app's background polls slowed
// by the relay. The result is set within about a second of virtual time. Reading the page only when the 15 s budget is
// spent makes every finished page keep running virtual time (app timers and polls, each poll pausing it for a real
// round trip), which is what reached the real-time limit under host load (#243 attempt 3, run 13).
test('262 e2e (AC1/AC2): a finished admin conversation page is read at once while the app keeps polling a slow API', { timeout: 45000 }, async (t) => {
  const { dom, page, polls } = await fixture(t, { pollDelayMs: 400, harness: `
    let step = 0;
    const timer = setInterval(() => {
      const history = document.querySelector('[aria-label="History for patient Order Cat"]');
      if (step === 0 && history) { history.click(); step++; }
      const tab = document.getElementById('conversationTab');
      if (step === 1 && tab && !tab.hidden) { tab.click(); step++; }
      const open = document.querySelector('[data-conversation-id]');
      if (step === 2 && open) { open.click(); step++; }
      if (step === 3 && document.getElementById('conversationMessages')?.children.length === 4) {
        document.body.dataset.conversationQa = document.getElementById('conversationChain').textContent.includes('intact') ? 'passed' : 'failed';
        clearInterval(timer);
      }
    }, 80);
  ` });
  assert.equal((dom.match(/data-conversation-qa="([^"]*)"/) ?? [null, 'no result'])[1], 'passed');
  assert.ok(page.virtualMs < 5000, `read at ${page.virtualMs} ms of virtual time (${polls} background polls, ${page.realMs} ms real), not after spending the 15000 ms budget`);
  assert.equal(page.finishedBy, 'done');
});
