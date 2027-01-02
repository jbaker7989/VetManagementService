// #37/#264 conversation viewer browser fixture: the real History UI over the real protected API and SQLite
// (behind a test-only same-origin relay carrying the cookie from the real OIDC code flow). Synthetic fixtures only.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { DatabaseSync } from 'node:sqlite';
import { AUTHORITY_FILE } from '../../lib/store.js';
import { createApp } from "../../server.js";
import { createTempStore } from "./app.js";
import { startOidcProvider } from "./oidc-provider.js";
import { call, clinicEnv, serve, signIn, seedAuditRows, systemActor } from "./audit-history.js";
const run = promisify(execFile);

// Test-only controlled stall (#264): "sign-in" holds the fixture OIDC provider's /authorize open.
export const FIXTURE_STALLS = Object.freeze({ "sign-in": ["/authorize"] });
export function stallFromEnv(env = process.env) {
  const stall = env.VET_TEST_CONVERSATION_FIXTURE_STALL;
  if (stall === undefined || stall === "") return undefined;
  if (!Object.hasOwn(FIXTURE_STALLS, stall)) throw new Error(`Unknown VET_TEST_CONVERSATION_FIXTURE_STALL ${JSON.stringify(stall)}; expected one of ${Object.keys(FIXTURE_STALLS).join(", ")}`);
  return stall;
}

export async function conversationViewerFixture(t, { harness, rows = 0, broken = false, subject = "oidc|admin-1", hops = false, stall = stallFromEnv() }) {
  assert.ok(process.env.QA_CHROME, "Set QA_CHROME to the path of a Chromium or Chrome executable");
  const temp = await createTempStore({ patients: [{ id: "p-order", name: "Order Cat", species: "cat" }] });
  t.after(() => temp.close());
  const provider = await startOidcProvider({ subject, stallPaths: stall ? FIXTURE_STALLS[stall] : [] });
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
  return { dom: stdout, temp, provider };
}
