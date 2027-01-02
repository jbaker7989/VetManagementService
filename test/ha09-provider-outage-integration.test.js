// #185 HA-09 integration: draft jobs deferred during a provider outage, on both storage adapters (SQLite always,
// PostgreSQL 16 when VET_PG_TEST_URL is set), and the chat, intake and Ask Rx routes catching the all-down error (K3).
// The provider pool is the K1 stub; no model is ever called for real. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.js";
import { createDurableState } from "../lib/durableState.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createWorkflowAudit } from "../lib/workflowAudit.js";
import { createAgentJobs } from "../lib/agents/jobs.js";
import { JOBS_TABLE } from "../lib/agents/jobRecords.js";
import { PROVIDER_UNAVAILABLE, PROVIDER_UNAVAILABLE_MESSAGE } from "../lib/agents/providerOutage.js";
import { createRxAgent } from "../lib/rxAgent.js";
import { createDrugCatalog } from "../lib/rx/drugCatalog.js";
import { sqliteFactory } from "./storage-contract/sqliteFactory.js";
import { browserFetch, createTempStore, issueSession } from "./helpers/app.js";
import { call, clinicEnv, serve, signIn } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { createProviderPoolStub, ProviderUnavailableError } from "./helpers/providerPoolStub.js";
import { evaluationGate, evidenceGate, recordEvidence } from "./helpers/specialistEvidence.js";

const ADMIN = { type: "staff", id: "admin-1", clinicId: null, role: "admin" };
const DESK = { type: "staff", id: "desk-1", clinicId: null, role: "staff" };
const EXEC = { type: "system", id: "agent", clinicId: null, role: "service" };
const SUMMARY = { reason: "Rex was limping on his left hind leg.", findings: "The vet examined Rex and found osteoarthritis.", treatment: "Rex had a full exam.", whenToCall: "Call us if Rex stops eating or seems worse." };
const HOUR = 60 * 60 * 1000;

const ADAPTERS = [["SQLite", sqliteFactory, false], ["PostgreSQL", async (t) => (await import("./storage-contract/postgresFactory.js")).postgresFactory(t),
  process.env.VET_PG_TEST_URL ? false : "set VET_PG_TEST_URL to run against PostgreSQL 16"]];

async function clinic(t, factory) {
  const open = {};
  t.after(async () => { await open.gate?.cancelAll(); }); // registered first, so it runs before the fixture is removed
  const fixture = await factory(t);
  const store = fixture.makeStore();
  const patient = await store.upsertPatient({ name: "Rex", species: "dog", owner: { name: "Sam Lee" } }, { source: "ui", actor: DESK });
  const visit = await store.upsertVisit({ patientId: patient.id, status: "in-treatment", reasonForVisit: "Limping on left hind leg", diagnosis: "Osteoarthritis",
    treatmentLog: [{ timestamp: "2026-12-20T10:00:00.000Z", performedBy: "Dr. Synthetic", note: "Full exam, joint palpated" }] }, { source: "ui", actor: DESK });
  const state = createDurableState({ authority: fixture.authority });
  const workflow = createWorkflowAudit({ dataStore: store, executor: EXEC });
  const gate = createApprovalGate({ store, state, workflow });
  const pool = createProviderPoolStub({ models: [{ provider: "stub-a", id: "model-a" }, { provider: "stub-b", id: "model-b" }] });
  const calls = [];
  const runModel = async ({ agentId, prompt }) => { calls.push({ agentId, prompt }); return JSON.stringify(SUMMARY); };
  const jobs = createAgentJobs({ evaluation: evidenceGate(store), store, state, approvals: gate, workflow, roster: { list: async () => [] }, feeSchedule: async () => [], env: {}, providerPool: pool, runModel });
  await store.setAgentState("visit-summary", "on", { actor: ADMIN, reason: "testing" });
  open.gate = gate;
  const drain = async () => { let n = 0; while (await jobs.runOnce()) if (++n > 20) throw new Error("runaway: a deferred job looped"); return n; };
  const job = async () => (await jobs.list(visit.id)).find((j) => j.agentId === "visit-summary");
  const row = async () => (await state.list(JOBS_TABLE, { owner: "open" })).find((r) => r.data.agentId === "visit-summary")
    ?? (await state.list(JOBS_TABLE, { owner: visit.id })).find((r) => r.data.agentId === "visit-summary");
  const drafts = async () => gate.listForStaff("none", async (id) => id.startsWith("agent:"));
  const close = () => store.upsertVisit({ id: visit.id, status: "closed" }, { source: "ui", actor: DESK });
  // Moves the job's clock back, as if it had been queued `ms` earlier (the PostgreSQL clock cannot be injected).
  const age = async (ms) => state.transition(JOBS_TABLE, (await row()).id, (data) => ({ data: { ...data, queuedAt: data.queuedAt - ms, ...(data.deferredAt ? { deferredAt: data.deferredAt - ms } : {}) } }));
  return { store, state, gate, pool, calls, jobs, drain, job, row, drafts, close, age, visit };
}

for (const [name, factory, skip] of ADAPTERS) {
  test(`HA-09 integration AC2 (${name}): a job closed during an outage is deferred without using an attempt, then resumes and drafts`, { skip }, async (t) => {
    const f = await clinic(t, factory);
    f.pool.down();
    await f.close();
    assert.equal(await f.drain(), 1, "the queued job is handled once, then waits");
    const deferred = await f.job();
    assert.equal(deferred.status, "deferred");
    assert.equal(deferred.attempts, 0, "a deferral never uses one of the three attempts");
    assert.equal(f.calls.length, 0, "nothing was sent to a model");
    // #163: the only agent messages are the fixture's recorded evaluation evidence.
    assert.deepEqual((await f.store.listAgentMessages({})).filter((m) => m.conversationId !== "specialist-eval-reports"), [], "no request was logged as sent");
    assert.equal(await f.drain(), 0, "still down: no work, and no loop");
    const [event] = await f.store.listAuditEvents({ action: "agent.job_deferred" });
    assert.equal(event.outcome, "failure");
    assert.deepEqual([event.metadata.reason, event.metadata.fromAgent, event.target.id], ["provider_unavailable", "visit-summary", f.visit.id]);
    assert.doesNotMatch(JSON.stringify(event), /Rex|Osteoarthritis|Limping/, "value-free");
    f.pool.up();
    assert.equal(await f.drain(), 1);
    const done = await f.job();
    assert.deepEqual([done.status, done.attempts], ["drafted", 1]);
    assert.equal(f.calls.length, 1);
    assert.equal((await f.drafts()).length, 1, "the draft reaches the review queue");
    assert.equal((await f.store.listAuditEvents({ action: "agent.job_deferred" })).length, 1, "one deferral recorded");
  });

  test(`HA-09 integration AC2 (${name}): a deferred job whose source visit changes goes stale instead of drafting`, { skip }, async (t) => {
    const f = await clinic(t, factory);
    f.pool.down();
    await f.close();
    await f.drain();
    assert.equal((await f.job()).status, "deferred");
    await f.store.upsertVisit({ id: f.visit.id, diagnosis: "Cruciate rupture" }, { source: "ui", actor: DESK });
    f.pool.up();
    await f.drain();
    const job = await f.job();
    assert.deepEqual([job.status, job.reason], ["skipped", "source_changed"]);
    assert.equal(f.calls.length, 0);
    assert.deepEqual(await f.drafts(), []);
  });

  test(`HA-09 integration AC2 (${name}): a 25-hour outage ends with the job stale, never run late`, { skip }, async (t) => {
    const f = await clinic(t, factory);
    f.pool.down();
    await f.close();
    await f.drain();
    await f.age(25 * HOUR);
    assert.equal(await f.drain(), 1, "a stale deferred job is closed even while providers are still down");
    const job = await f.job();
    assert.deepEqual([job.status, job.reason], ["skipped", "too_old"]);
    f.pool.up();
    assert.equal(await f.drain(), 0);
    assert.equal(f.calls.length, 0, "never run late");
    assert.deepEqual(await f.drafts(), []);
  });

  test(`HA-09 integration AC2 (${name}): an outage found mid-run (the model call itself) also defers, and re-checks later`, { skip }, async (t) => {
    const f = await clinic(t, factory);
    let down = true;
    const jobs = createAgentJobs({ evaluation: evidenceGate(f.store), store: f.store, state: f.state, approvals: f.gate, workflow: createWorkflowAudit({ dataStore: f.store, executor: EXEC }),
      roster: { list: async () => [] }, feeSchedule: async () => [], env: {}, providerPool: f.pool,
      runModel: async () => { if (down) throw new ProviderUnavailableError(); return JSON.stringify(SUMMARY); } });
    await f.close();
    assert.equal(await jobs.runOnce(), true);
    assert.equal(await jobs.runOnce(), false, "re-checked after the retry delay, not in a tight loop");
    const job = await f.job();
    assert.deepEqual([job.status, job.attempts], ["deferred", 0]);
    down = false;
    await f.state.transition(JOBS_TABLE, (await f.row()).id, (data) => ({ data: { ...data, nextAt: data.nextAt - 60_000 } }));
    assert.equal(await jobs.runOnce(), true);
    assert.equal((await f.job()).status, "drafted");
  });
}

// --- the optional secondary provider (#214 delivers it; this proves draft agents never use it) -------------------
// Runs against the K1 stub here and against #214's real pool once it is merged (Codex, integration).
const poolModule = await import("../lib/agents/providerPool.js").catch(() => null);
const realPool = poolModule?.createProviderPool ?? null;
const ProviderAttemptError = poolModule?.ProviderAttemptError ?? class extends Error {};
const POOLS = [["K1 stub", async () => createProviderPoolStub({ models: [{ provider: "openrouter", id: "primary" }, { provider: "openai", id: "secondary" }] }), false],
  // #163: the primary has its own recorded visit-summary evidence; the secondary has none.
  ["#214 provider pool", async (store) => {
    await recordEvidence(store, ["visit-summary"], { model: { provider: "openrouter", id: "primary" } });
    const gate = await evaluationGate(store);
    return realPool({ env: { VET_MODE: "development", VET_AGENT_MODELS: "openrouter/primary,openai/secondary" }, store, now: Date.now, diagnostics: () => {},
      eligibility: { clinical: async () => false, rx: async () => false, specialist: (model, agentId) => gate.isEligible(agentId, model) } });
  },
    realPool ? false : "runs at integration, once #214's lib/agents/providerPool.js is merged"]];
for (const [name, make, skip] of POOLS) {
  test(`HA-09 integration AC3 (${name}): a draft agent never uses a secondary provider without its own evidence`, { skip }, async (t) => {
    const f = await clinic(t, sqliteFactory);
    const pool = await make(f.store);
    assert.deepEqual((await pool.candidates("visit-summary")).map((m) => m.provider), ["openrouter"], "only the first configured model");
    if (pool.down) pool.down("openrouter");
    else for (let i = 0; i < 5; i++) await pool.run("visit-summary", async () => { throw new ProviderAttemptError("server_error"); }).catch(() => {}); // Codex N4: the real pool classifies only ProviderAttemptError
    assert.equal((await pool.status()).providers.find((p) => p.provider === "openrouter").state, "open", "the primary's breaker opened");
    assert.equal((await pool.status()).providers.find((p) => p.provider === "openai").state, "closed", "the secondary is up");
    assert.deepEqual(await pool.candidates("visit-summary"), [], "with the primary open, a draft agent has no model, even though the secondary is up");
    const used = [];
    const jobs = createAgentJobs({ evaluation: evidenceGate(f.store), store: f.store, state: f.state, approvals: f.gate, workflow: createWorkflowAudit({ dataStore: f.store, executor: EXEC }),
      roster: { list: async () => [] }, feeSchedule: async () => [], env: {}, providerPool: pool,
      runModel: async ({ agentId }) => pool.run(agentId, async (model) => { used.push(model.provider); return JSON.stringify(SUMMARY); }) });
    await f.close();
    await jobs.runOnce();
    assert.equal((await f.job()).status, "deferred");
    assert.deepEqual(used, [], "the job was deferred, not sent to the secondary");
  });
}

// --- chat, intake and Ask Rx (K3) --------------------------------------------------------------------------
async function chatApp(t, { onPrompt, providerPool } = {}) {
  const temp = await createTempStore();
  const app = createApp({ dataStore: temp.store, env: { VET_MODE: "development" }, approvals: createApprovalGate({ store: temp.store, timeoutMs: 1000 }), providerPool: providerPool ?? null,
    getSession: async () => ({ subscribe: () => () => {}, async prompt(message) { await onPrompt(message); } }) });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const fetch = browserFetch(url);
  const sessionId = await issueSession({ fetch });
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await temp.close(); });
  const ndjson = async (route, body) => {
    const response = await fetch(route, { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify({ sessionId, ...body }) });
    return (await response.text()).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  };
  return { ...temp, fetch, sessionId, ndjson };
}

test("HA-09 integration AC1: chat and text intake show the unavailable message with its code, and audit the outage value-free", async (t) => {
  const f = await chatApp(t, { onPrompt: async () => { throw new ProviderUnavailableError(); } });
  const chat = await f.ndjson("/api/chat", { message: "Check in Rex please" });
  assert.deepEqual(chat.find((event) => event.type === "error"), { type: "error", message: PROVIDER_UNAVAILABLE_MESSAGE, code: PROVIDER_UNAVAILABLE });
  const intake = await f.ndjson("/api/upload", { filename: "notes.txt", content: "Rex, a dog, limping since Tuesday" });
  assert.deepEqual(intake.find((event) => event.type === "error"), { type: "error", message: PROVIDER_UNAVAILABLE_MESSAGE, code: PROVIDER_UNAVAILABLE });
  const events = await f.store.listAuditEvents({ action: "agent.provider_unavailable" });
  assert.deepEqual(events.map((e) => [e.outcome, e.metadata.source, e.metadata.reason]), [["failure", "chat", "provider_unavailable"], ["failure", "intake", "provider_unavailable"]]);
  assert.doesNotMatch(JSON.stringify(events), /Rex|limping|Check in/);
  const other = await (await chatApp(t, { onPrompt: async () => { throw new Error("SQLITE_IOERR /var/db"); } })).ndjson("/api/chat", { message: "hello" });
  assert.equal(other.find((event) => event.type === "error").code, undefined, "other failures keep the generic error without a code");
});

test("HA-09 integration AC1: Ask Rx returns 503 with the unavailable message and code, and audits the outage", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "Rex", species: "dog", owner: { name: "Sam Lee" } }], visits: [{ id: "v-1", patientId: "p-1", status: "checked-in", medications: [] }] });
  const provider = await startOidcProvider({ subject: "oidc|vet-1" });
  const rxAgent = createRxAgent({ store: temp.store, clinicId: "north", catalog: createDrugCatalog(), sessionFactory: async () => ({
    subscribe: () => () => {}, async prompt() { throw new ProviderUnavailableError(); }, dispose() {} }) });
  const app = await serve(createApp({ dataStore: temp.store, rxEnablement: { status: async () => ({ enabled: true }) }, rxAgent, providerPool: null,
    env: clinicEnv({ issuer: provider.issuer, members: [{ sub: "oidc|vet-1", id: "vet-1", role: "veterinarian" }] }), allowLoopbackOIDCForTests: true,
    getSession: async () => { throw new Error("never"); } }));
  t.after(async () => { await app.close(); await provider.close(); await temp.close(); });
  const headers = { ...await signIn(app.base, provider), "Content-Type": "application/json" };
  const { sessionId } = JSON.parse((await call(app.base, "/api/session", { method: "POST", headers, body: {} })).body);
  const response = await call(app.base, "/api/visits/v-1/rx-consultations", { method: "POST", headers, body: { sessionId, question: "Options for Rex?" } });
  assert.equal(response.status, 503);
  const body = JSON.parse(response.body);
  assert.equal(body.error, PROVIDER_UNAVAILABLE_MESSAGE);
  assert.equal(body.code, PROVIDER_UNAVAILABLE);
  const [event] = await temp.store.listAuditEvents({ action: "agent.provider_unavailable" });
  assert.deepEqual([event.outcome, event.metadata.source, event.metadata.reason, event.target.id], ["failure", "ui", "provider_unavailable", "v-1"]);
});

test("HA-09 integration AC1: GET /api/agents/status reports the pool value-free; staff see no reasons, admins do", async (t) => {
  const pool = createProviderPoolStub({ models: [{ provider: "stub-a", id: "secret-model-id" }] });
  const temp = await createTempStore();
  const members = [{ sub: "oidc|admin-1", id: "admin-1", role: "admin" }, { sub: "oidc|desk-1", id: "desk-1", role: "staff" }];
  const people = {};
  for (const { sub, id } of members) {
    const provider = await startOidcProvider({ subject: sub });
    const app = await serve(createApp({ dataStore: temp.store, providerPool: pool, env: clinicEnv({ issuer: provider.issuer, members }), allowLoopbackOIDCForTests: true }));
    const headers = await signIn(app.base, provider);
    people[id] = async () => { const r = await call(app.base, "/api/agents/status", { headers }); return { status: r.status, body: JSON.parse(r.body), cache: r.headers?.["cache-control"] }; };
    t.after(async () => { await app.close(); await provider.close(); });
  }
  t.after(() => temp.close());
  assert.deepEqual((await people["desk-1"]()).body, { available: true, providers: [{ provider: "stub-a", state: "closed", since: null }] });
  pool.down(null, "not_evaluated");
  const desk = await people["desk-1"]();
  assert.equal(desk.status, 200);
  assert.equal(desk.body.available, false);
  assert.equal(desk.body.providers[0].reason, undefined, "staff see that it is down, not why");
  const admin = await people["admin-1"]();
  assert.deepEqual([admin.body.available, admin.body.providers[0].state, admin.body.providers[0].reason], [false, "open", "not_evaluated"]);
  assert.doesNotMatch(JSON.stringify(admin.body), /secret-model-id/, "no model ids or other values");
  const unbound = await createTempStore(); // the store above is bound to clinic "north"
  const none = await serve(createApp({ dataStore: unbound.store, providerPool: null, env: { VET_MODE: "development" } })); // Codex N5: explicit, createApp now defaults to the process pool
  t.after(async () => { await none.close(); await unbound.close(); });
  const fetch = browserFetch(none.base);
  await issueSession({ fetch });
  const open = await fetch("/api/agents/status", { headers: { "X-Requested-With": "vet-agent" } });
  assert.deepEqual(await open.json(), { available: true, providers: [] }, "without a pool (before #214 is wired) nothing is reported down");
});
