// #37/#264 conversation viewer browser fixture: the real History UI over the real protected API and SQLite
// (behind a test-only same-origin relay carrying the cookie from the real OIDC code flow). Synthetic fixtures only.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from 'node:sqlite';
import { AUTHORITY_FILE } from '../../lib/store.js';
import { createApp } from "../../server.js";
import { createTempStore } from "./app.js";
import { startOidcProvider } from "./oidc-provider.js";
import { call, clinicEnv, serve, signIn, seedAuditRows, systemActor } from "./audit-history.js";
import { createFixturePhases } from "./fixturePhases.js";
import { loadPage } from "./chromePage.js";

const BACKGROUND_POLL = /^\/api\/(actions|agents\/status)(\?|$)/;

// Test-only controlled faults (#264), as fixture OIDC provider options: "sign-in" holds /authorize
// open (a silent socket; only the phase deadline ends it); "sign-in-truncated" sends a truncated
// /authorize response and closes the socket (the request itself must fail).
export const FIXTURE_STALLS = Object.freeze({ "sign-in": { stallPaths: ["/authorize"] }, "sign-in-truncated": { truncatePaths: ["/authorize"] } });
export function stallFromEnv(env = process.env) {
  const stall = env.VET_TEST_CONVERSATION_FIXTURE_STALL;
  if (stall === undefined || stall === "") return undefined;
  if (!Object.hasOwn(FIXTURE_STALLS, stall)) throw new Error(`Unknown VET_TEST_CONVERSATION_FIXTURE_STALL ${JSON.stringify(stall)}; expected one of ${Object.keys(FIXTURE_STALLS).join(", ")}`);
  return stall;
}

// Ordinary deadlines (ms) are fixed: every pre-Chrome phase 10 s, Chrome 35 s (above its unchanged 30 s
// limit below), each cleanup release 5 s. Only a controlled stall gets a short deadline, and only from the
// moment the stalled request reaches the provider (VET_TEST_CONVERSATION_FIXTURE_STALL_MS, default 2 s),
// so slow ordinary setup under host load is never cut off by a test deadline.
export const DEFAULT_PHASE_MS = 10000;
export const CHROME_PHASE_MS = 35000;
export const CLEANUP_MS = 5000;
export const DEFAULT_STALL_MS = 2000;
export function stallMsFromEnv(env = process.env) {
  const raw = env.VET_TEST_CONVERSATION_FIXTURE_STALL_MS;
  if (raw === undefined || raw === "") return DEFAULT_STALL_MS;
  const ms = Number(raw);
  if (!Number.isInteger(ms) || ms <= 0) throw new Error(`VET_TEST_CONVERSATION_FIXTURE_STALL_MS must be a positive integer, got ${JSON.stringify(raw)}`);
  return ms;
}

const closeServer = (server) => new Promise((resolve, reject) => {
  server.closeAllConnections?.();
  server.close((error) => (error && error.code !== "ERR_SERVER_NOT_RUNNING" ? reject(error) : resolve()));
});

// Every setup step runs as a named, finite phase (see fixturePhases.js); a stall fails with the phase,
// its sanitized step and the completed phases. Cleanup is registered before any resource exists and
// releases each resource in reverse order under its own deadline, so one stuck release (for example
// store.close() queued behind an unresolved authority operation) cannot keep servers or files alive.
// Test-only: testHooks.beforeStore/beforeSignIn slow ordinary setup on purpose; testHooks.afterStore lets
// the integration test stall the store's close; cleanupMsFor shortens one named resource's release bound.
export async function conversationViewerFixture(t, { harness, rows = 0, broken = false, subject = "oidc|admin-1", hops = false, stall = stallFromEnv(), stallMs = stallMsFromEnv(), cleanupMsFor = {}, pollDelayMs = 0, testHooks = {} }) {
  assert.ok(process.env.QA_CHROME, "Set QA_CHROME to the path of a Chromium or Chrome executable");
  const phases = createFixturePhases({ fixture: "conversation-viewer", phaseMs: DEFAULT_PHASE_MS, cleanupMs: CLEANUP_MS, signal: t.signal, log: (message) => t.diagnostic?.(message) });
  const defer = (name, release) => phases.defer(name, release, cleanupMsFor[name] ? { ms: cleanupMsFor[name] } : {});
  t.after(() => phases.cleanup());
  const directories = [];
  const ports = {};
  phases.track("directories", directories);
  phases.track("ports", ports);

  const temp = await phases.phase("store", async () => {
    await testHooks.beforeStore?.();
    const created = await createTempStore({ patients: [{ id: "p-order", name: "Order Cat", species: "cat" }] });
    directories.push(created.directory);
    defer("store-directory", () => rm(created.directory, { recursive: true, force: true }));
    defer("store", () => created.store.close?.());
    return created;
  });
  testHooks.afterStore?.(temp);
  const provider = await phases.phase("oidc-provider", async () => {
    const started = await startOidcProvider({ subject, ...(stall ? FIXTURE_STALLS[stall] : {}) });
    defer("oidc-provider", () => started.close());
    ports["oidc-provider"] = started.port;
    phases.track("heldRequests", started.held);
    return started;
  });
  const running = await phases.phase("app-server", async () => {
    const served = await serve(createApp({ dataStore: temp.store, env: clinicEnv({ issuer: provider.issuer }), allowLoopbackOIDCForTests: true }));
    defer("app-server", () => served.close());
    ports["app-server"] = Number(new URL(served.base).port);
    return served;
  });
  const headers = await phases.phase("sign-in", async (signal, step, tighten) => {
    provider.whenHeld().then(() => tighten(stallMs)); // only a held (controlled) request ever resolves this
    await testHooks.beforeSignIn?.();
    return signIn(running.base, provider, { signal, onStep: step });
  });
  const actor = { type: 'system', id: 'fixture', role: 'service', clinicId: null };
  const initiator = { type: 'staff', id: 'vet-1', role: 'veterinarian', clinicId: null };
  await phases.phase("seed-messages", async (_signal, step) => {
    if (hops) { // #56: a legacy row, then a depth-1 hop with a depth-2 child hop and its reply.
      const service = { type: 'system', id: 'agent-workflow', role: 'service', clinicId: null };
      const hop = (fields) => { step(`append ${fields.kind} depth ${fields.depth ?? "legacy"}`); return temp.store.appendAgentMessage({ conversationId: 'c-hops', initiator: service, runId: 'run-hops', ...fields }, { actor }); };
      await hop({ fromAgent: 'ask-rx', toAgent: 'rx-recommendation', kind: 'request', content: 'Legacy row', initiator });
      const root = await hop({ fromAgent: 'workflow', toAgent: 'visit-summary', kind: 'request', content: 'Root hop', depth: 1 });
      const child = await hop({ fromAgent: 'visit-summary', toAgent: 'bill-draft', kind: 'request', content: 'Child hop', depth: 2, parentMessageId: root.messageId });
      await hop({ fromAgent: 'bill-draft', toAgent: 'visit-summary', kind: 'response', content: 'Child reply', depth: 2, parentMessageId: child.messageId });
    } else {
      step("append request");
      await temp.store.appendAgentMessage({ conversationId: 'c-browser', fromAgent: 'clinic', toAgent: 'rx-recommendation', kind: 'request', initiator, content: 'Consultation request from the clinic agent.\nRequested by: veterinarian vet-1\nPatient id: p-order\nVisit id: v-order\n<script>window.xssExecuted=true</script>' }, { actor });
      for (const kind of ['response', 'validation', 'error']) {
        step(`append ${kind}`);
        await temp.store.appendAgentMessage({ conversationId: 'c-browser', fromAgent: 'rx-recommendation', toAgent: 'clinic', kind, initiator, content: kind === 'validation' ? '{"errors":[]}' : 'Synthetic ' + kind }, { actor });
      }
    }
  });
  if (broken) {
    await phases.phase("break-chain", async () => {
      const db = new DatabaseSync(path.join(path.dirname(temp.patientsPath), AUTHORITY_FILE));
      try {
        db.exec("DROP TRIGGER agent_messages_no_update; UPDATE agent_messages SET content='synthetic changed content' WHERE seq=2");
      } finally {
        db.close();
      }
    });
  }
  // Identical timestamps: only the audit sequence can order these.
  const now = new Date("2026-05-01T00:00:00.000Z");
  await phases.phase("seed-audit", () => seedAuditRows(temp, Array.from({ length: rows }, () => ({ input: { actor: systemActor(), action: "patient.update", outcome: "success", target: { type: "patient", id: "p-order" } }, now }))));
  const assets = await phases.phase("assets", async (signal) => Object.fromEntries(await Promise.all(["index.html", "app.js", "paging.js", "agents.js", "history.js", "prescriptionHistory.js"].map(async (name) => [name, await readFile(new URL(`../../public/${name}`, import.meta.url), { encoding: "utf8", signal })]))));
  let polls = 0;
  const relay = await phases.phase("relay", async () => {
    const requests = new AbortController();
    const server = createServer(async (req, res) => {
      if (req.url.startsWith("/api/")) {
        try {
          if (BACKGROUND_POLL.test(req.url)) {
            polls++;
            if (pollDelayMs) await delay(pollDelayMs, undefined, { signal: requests.signal });
          }
          const response = await call(running.base, req.url, { signal: requests.signal, headers: { ...headers, ...(req.method === "POST" ? { "Content-Type": "application/json" } : {}) }, method: req.method, ...(req.method === "POST" ? { body: {} } : {}) });
          res.writeHead(response.status, { "Content-Type": response.headers["content-type"] ?? "application/json" });
          return res.end(response.body);
        } catch {
          // The app server closed during cleanup; release this response instead of leaving it open.
          if (!res.headersSent) res.writeHead(502);
          return res.end();
        }
      }
      if (req.url === "/styles.css") { res.writeHead(200, { "Content-Type": "text/css" }); return res.end("[hidden]{display:none!important}"); }
      const asset = assets[req.url.slice(1)];
      if (asset) { res.setHeader("Content-Type", "text/javascript"); return res.end(asset); }
      res.setHeader("Content-Type", "text/html");
      res.end(assets["index.html"].replace('<script type="module" src="/app.js"></script>', `<script>${harness}</script><script type="module" src="/app.js"></script>`));
    }).listen(0, "127.0.0.1");
    defer("relay", () => {
      requests.abort();
      return closeServer(server);
    });
    await once(server, "listening");
    ports.relay = server.address().port;
    return server;
  });
  // The runner owns its temporary profile and child process. The fixture deadline also cancels the runner.
  const page = await phases.phase("chrome", (signal, step) => {
    step("Chromium navigation and page progress");
    return loadPage(`http://127.0.0.1:${relay.address().port}/`, {
      budget: 15000,
      timeout: 30000,
      done: "[data-conversation-qa]",
      signal,
      onLaunch: ({ profile }) => directories.push(profile),
    });
  }, { ms: CHROME_PHASE_MS });
  return { dom: page.dom, temp, provider, page, polls };
}
