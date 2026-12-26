// #186 OBS-01 integration: real HTTP, staff OIDC, machine credentials and the SQLite clinic authority, the durable
// approval queue and agent jobs, and the real provider pool driven by a fake provider (no model is called). The scrape
// is refused to everyone but an administrator or a metrics-read client, and the exposition carries none of the
// synthetic identifiers used. With VET_PG_TEST_URL the same aggregates and pool/retry counters run on PostgreSQL 16.
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createDurableState } from "../lib/durableState.js";
import { createWorkflowAudit } from "../lib/workflowAudit.js";
import { ProviderAttemptError, createProviderPool } from "../lib/agents/providerPool.js";
import { createMemoryState } from "../lib/durableState.js";
import { collectOperationalGauges, createMetrics, renderExposition } from "../lib/metrics.js";
import { databaseCheckpoints, initialState, openCheckpoint } from "../lib/archive/checkpoint.js";
import { createTempStore } from "./helpers/app.js";
import { ORIGIN, TOKENS, call, clinicEnv, machine, serve, sha256, signIn } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";

const METRICS_TOKEN = "metricsScrapeSynthetic_0123456789abcdef";
const MEMBERS = [["admin-1", "admin"], ["desk-1", "staff"]].map(([id, role]) => ({ sub: `oidc|${id}`, id, role }));
const SYNTHETIC = ["SYN-PATIENT-7781", "owner-syn-5512", "Rex Syntheticus", "555-0199", "SYN-VISIT-3301", "syn-session-4410", "admin-1", "desk-1", "oidc|"];
const CATALOG = { catalogVersion: "syn-catalog-1", sources: { ecfr: { asOf: "2026-12-01" } } };
const sample = (text, line) => { const m = new RegExp(`^${line.replace(/[{}()[\]|.+*?^$\\]/g, "\\$&")} (\\S+)$`, "m").exec(text); return m ? Number(m[1]) : undefined; };
const assertNoSynthetic = (text) => { for (const value of SYNTHETIC) assert.ok(!text.includes(value), `exposition leaked ${value}`); };

const metricsEnv = (issuer, extra = {}) => ({
  ...clinicEnv({ issuer, members: MEMBERS }),
  VET_API_CLIENTS: JSON.stringify([
    { id: "reader", sha256: sha256(TOKENS.read), permissions: ["read", "contact"] },
    { id: "scraper", sha256: sha256(METRICS_TOKEN), permissions: ["metrics-read"] },
  ]),
  VET_METRICS_ENABLED: "true",
  ...extra,
});

test("OBS-01 integration AC1/AC2: HTTP, queue, job and provider activity is scraped by operators only, with bounded labels", async (t) => {
  const temp = await createTempStore({
    patients: [{ id: "SYN-PATIENT-7781", name: "Rex Syntheticus", species: "dog", owner: { name: "owner-syn-5512", phone: "555-0199" } }],
    visits: [{ id: "SYN-VISIT-3301", patientId: "SYN-PATIENT-7781", status: "in-treatment", reasonForVisit: "limping" }],
  });
  const service = { type: "system", id: "agent", clinicId: "north", role: "service" };
  const state = createDurableState({ authority: temp.store.authority });
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor: service });
  const approvals = createApprovalGate({ store: temp.store, state, workflow, executor: service, timeoutMs: 60_000 });
  const metrics = createMetrics();
  const pool = createProviderPool({
    env: { VET_AGENT_MODELS: "openrouter/syn-model-a,openai/syn-model-b" }, mode: "development", metrics,
    eligibility: { clinical: async () => true, rx: async () => true },
  });

  // A pending proposal and a queued draft job: real durable rows in the clinic authority.
  const proposal = approvals.propose("syn-session-4410", "upsert_patient", { id: "SYN-PATIENT-7781", weightKg: 30 }, "chat", service);
  proposal.catch(() => {});
  await state.put("agent_jobs", { id: "job-syn-1", owner: "open", ttlMs: 3_600_000,
    data: { agentId: "visit-summary", event: "visit.closed", visitId: "SYN-VISIT-3301", status: "queued", attempts: 0, queuedAt: Date.now(), nextAt: Date.now() + 3_600_000 } });
  await temp.store.snapshot("scheduled");

  // Fake provider activity through the real pool: one 5xx on the first provider, then a served attempt with usage.
  await pool.run("clinic", async (model, context) => {
    if (model.provider === "openrouter") throw new ProviderAttemptError("server_error");
    context.usage = { totalTokens: 321, cost: { total: 0.0125 } };
    return model;
  });

  const apps = {};
  const closers = [];
  for (const { id } of MEMBERS) {
    const provider = await startOidcProvider({ subject: `oidc|${id}` });
    const app = await serve(createApp({ dataStore: temp.store, state, approvals, workflow, providerPool: pool, metrics, catalogManifest: CATALOG,
      env: metricsEnv(provider.issuer), allowLoopbackOIDCForTests: true }));
    apps[id] = { app, headers: await signIn(app.base, provider) };
    closers.push(async () => { await app.close(); await provider.close(); });
  }
  const disabledProvider = await startOidcProvider({ subject: "oidc|admin-1" });
  const disabled = await serve(createApp({ dataStore: temp.store, state, approvals, workflow, metrics: createMetrics(), catalogManifest: CATALOG,
    env: metricsEnv(disabledProvider.issuer, { VET_METRICS_ENABLED: "false" }), allowLoopbackOIDCForTests: true }));
  closers.push(async () => { await disabled.close(); await disabledProvider.close(); });
  t.after(async () => { await approvals.cancelAll(); for (const close of closers) await close(); await temp.close(); });

  const admin = apps["admin-1"];
  const desk = apps["desk-1"];
  // Normal and malformed requests carrying synthetic identifiers in paths, queries and bodies.
  assert.equal((await call(admin.app.base, "/api/patients", { headers: admin.headers })).status, 200);
  assert.equal((await call(admin.app.base, "/api/patients/SYN-PATIENT-7781/contact?owner=owner-syn-5512", { headers: machine(TOKENS.read) })).status, 200);
  assert.equal((await call(admin.app.base, "/api/no-such-route/SYN-PATIENT-7781?q=Rex%20Syntheticus", { headers: admin.headers })).status, 404);
  const malformed = await call(admin.app.base, "/api/session", { method: "POST", headers: { ...admin.headers, "Content-Type": "application/json" }, body: "{\"owner\":\"owner-syn-5512\"" });
  assert.ok(malformed.status >= 400);

  // Denials: a non-admin staff member, a client without the scope, a bad token and an unauthenticated browser.
  const deskScrape = await call(desk.app.base, "/api/metrics", { headers: desk.headers });
  assert.equal(deskScrape.status, 403);
  assert.doesNotMatch(deskScrape.body, /vet_/);
  assert.equal((await call(admin.app.base, "/api/metrics", { headers: machine(TOKENS.read) })).status, 403, "read does not imply metrics-read");
  assert.equal((await call(admin.app.base, "/api/metrics", { headers: machine("wrongTokenSynthetic_0123456789abcdefghij") })).status, 401);
  const anonymous = await call(admin.app.base, "/api/metrics", { headers: { Origin: ORIGIN, "X-Requested-With": "vet-agent" } });
  assert.ok([401, 403].includes(anonymous.status), `anonymous scrape refused (${anonymous.status})`);
  assert.doesNotMatch(anonymous.body, /vet_/);
  assert.equal((await call(disabled.base, "/api/metrics", { headers: machine(METRICS_TOKEN) })).status, 404, "disabled answers as an unknown route");
  const denials = await temp.store.listAuditEvents({ action: "metrics.read" });
  assert.ok(denials.some((e) => e.outcome === "denied" && e.actor.id === "desk-1"), "the refused staff scrape is audited");

  // Operators: an administrator and the dedicated scrape credential.
  const viaAdmin = await call(admin.app.base, "/api/metrics", { headers: admin.headers });
  assert.equal(viaAdmin.status, 200, viaAdmin.body);
  const scraped = await call(admin.app.base, "/api/metrics", { headers: machine(METRICS_TOKEN) });
  assert.equal(scraped.status, 200);
  assert.match(scraped.headers["content-type"], /^text\/plain; version=0\.0\.4/);
  assert.equal(scraped.headers["cache-control"], "no-store");
  const text = scraped.body;

  assert.ok(sample(text, 'vet_http_requests_total{method="GET",route="/api/patients",status="200"}') >= 1);
  assert.ok(sample(text, 'vet_http_requests_total{method="GET",route="/api/patients/:id/contact",status="200"}') >= 1);
  assert.ok(sample(text, 'vet_http_requests_total{method="GET",route="unmatched",status="404"}') >= 1, "an unknown route uses the fixed bucket");
  assert.ok(sample(text, 'vet_http_requests_total{method="GET",route="/api/metrics",status="403"}') >= 1, "refused scrapes are counted too");
  assert.ok(sample(text, 'vet_http_request_duration_seconds_count{method="GET",route="/api/patients"}') >= 1);
  assert.equal(sample(text, "vet_approval_queue_depth"), 1);
  assert.ok(sample(text, "vet_approval_queue_oldest_age_seconds") >= 0);
  assert.equal(sample(text, 'vet_agent_jobs{state="queued"}'), 1);
  assert.equal(sample(text, 'vet_agent_jobs{state="running"}'), 0, "a measured zero");
  assert.equal(sample(text, 'vet_provider_attempts_total{agent="clinic",provider="openrouter",outcome="server_error"}'), 1);
  assert.equal(sample(text, 'vet_provider_attempts_total{agent="clinic",provider="openai",outcome="success"}'), 1);
  assert.equal(sample(text, 'vet_provider_tokens_total{agent="clinic",provider="openai"}'), 321);
  assert.equal(sample(text, 'vet_provider_cost_usd_total{agent="clinic",provider="openai"}'), 0.0125);
  assert.equal(sample(text, 'vet_provider_attempt_duration_seconds_count{agent="clinic",provider="openrouter"}'), 1);
  assert.ok(sample(text, "vet_rx_catalog_age_days") >= 0);
  assert.ok(sample(text, "vet_snapshot_age_seconds") >= 0);
  for (const source of ["approvals", "jobs", "snapshots", "catalog"]) assert.equal(sample(text, `vet_metrics_source_up{source="${source}"}`), 1, source);
  assert.ok(!/^vet_db_pool_connections/m.test(text), "SQLite has no pool: the series is missing, not zero");
  assert.ok(!/^vet_archive_backlog_events/m.test(text), "no archiver has run: the backlog is missing, not zero");
  assert.ok(!/source="archive"/.test(text));
  assertNoSynthetic(text);
  assert.doesNotMatch(text, /Bearer|metricsScrape|readToken|cookie/i);
  const routes = [...text.matchAll(/route="([^"]*)"/g)].map((m) => m[1]);
  for (const route of routes) assert.match(route, /^(unmatched|other|invalid|\/[A-Za-z0-9_\-/:.|]*)$/);

  // Once an archiver has a checkpoint, the backlog is every committed audit event it has not acknowledged.
  const checkpoint = await openCheckpoint(databaseCheckpoints(temp.store.authority), { clinicId: "north" });
  await checkpoint.commit(initialState("north"));
  await checkpoint.release();
  const archived = (await call(admin.app.base, "/api/metrics", { headers: machine(METRICS_TOKEN) })).body;
  const committed = (await temp.store.getAuditHealth()).lastSequence;
  assert.ok(committed > 0);
  assert.ok(sample(archived, "vet_archive_backlog_events") >= committed - 1, "the backlog counts the unarchived events");
  assert.ok(sample(archived, "vet_archive_backlog_oldest_age_seconds") >= 0);
  assert.equal(sample(archived, 'vet_metrics_source_up{source="archive"}'), 1);
  assertNoSynthetic(archived);
});

test("OBS-01 integration AC1: during a storage outage the scrape credential still sees process counters and down sources; staff stay fail closed; slow scrapes do not queue queries", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "SYN-PATIENT-7781", name: "Rex Syntheticus", species: "dog" }] });
  t.after(() => temp.close());
  // The clinic authority hangs on every read and the store cannot verify its binding or readiness (a stuck disk/database).
  let reads = 0;
  const stuck = { clockSource: "host", read: () => { reads += 1; return new Promise(() => {}); }, write: () => new Promise(() => {}), acquireLock: async () => null };
  const outage = async () => { throw Object.assign(new Error("SQLITE_IOERR: SYN-PATIENT-7781 disk I/O error"), { code: "STORAGE_UNAVAILABLE" }); };
  const dataStore = { ...temp.store, authority: stuck, bindClinic: outage, checkReady: outage, getClinicBinding: outage, listPatients: outage, appendAuditEvent: outage, getAuditHealth: outage };
  const metrics = createMetrics();
  const provider = await startOidcProvider({ subject: "oidc|admin-1" });
  const state = createMemoryState();
  const app = await serve(createApp({ dataStore, state, metrics, catalogManifest: CATALOG, env: { ...metricsEnv(provider.issuer), VET_METRICS_SOURCE_TIMEOUT_MS: "100" }, allowLoopbackOIDCForTests: true }));
  t.after(async () => { await app.close(); await provider.close(); });

  assert.equal((await call(app.base, "/api/patients", { headers: machine(TOKENS.read) })).status, 503, "the clinic API is unavailable");
  const scrapes = [];
  for (let i = 0; i < 5; i++) {
    const started = Date.now();
    scrapes.push(await call(app.base, "/api/metrics", { headers: machine(METRICS_TOKEN) }));
    assert.ok(Date.now() - started < 2000, "a scrape answers within its source timeouts");
  }
  for (const scraped of scrapes) assert.equal(scraped.status, 200);
  const text = scrapes.at(-1).body;
  assert.ok(sample(text, 'vet_http_requests_total{method="GET",route="unmatched",status="503"}') >= 1 || sample(text, 'vet_http_requests_total{method="GET",route="/api/patients",status="503"}') >= 1,
    "the outage's 503s are visible");
  for (const source of ["approvals", "jobs", "snapshots", "archive"]) assert.equal(sample(text, `vet_metrics_source_up{source="${source}"}`), 0, source);
  assert.equal(sample(text, 'vet_metrics_source_up{source="catalog"}'), 1);
  assert.ok(!/^vet_approval_queue_depth /m.test(text), "an unmeasured queue is missing, not zero");
  assert.ok(reads <= 4, `repeated scrapes keep at most one stuck query per source (${reads} reads)`);
  assertNoSynthetic(text);
  assert.doesNotMatch(text, /SQLITE_IOERR/);

  // Staff and other machine clients keep the full API chain: no data, no exposition.
  assert.equal((await call(app.base, "/api/metrics", { headers: machine(TOKENS.read) })).status, 503);
  const browser = await call(app.base, "/api/metrics", { headers: { Origin: ORIGIN, "X-Requested-With": "vet-agent" } });
  assert.notEqual(browser.status, 200);
  assert.doesNotMatch(browser.body, /vet_/);
  assert.equal((await call(app.base, "/api/metrics", { headers: machine("wrongTokenSynthetic_0123456789abcdefghij") })).status, 401);
});

test("OBS-01 integration AC1/AC2: a volume bound to another clinic serves process counters only, never its durable counts", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "SYN-PATIENT-7781", name: "Rex Syntheticus", species: "dog" }] });
  t.after(() => temp.close());
  // A synthetic volume onboarded for clinic "south", with work in its queue, jobs and snapshots.
  await temp.store.bindClinic("south");
  const state = createDurableState({ authority: temp.store.authority });
  await state.put("pending_approvals", { id: "syn-proposal-south", owner: "syn-session-4410", ttlMs: 600_000, data: { tool: "upsert_patient", proposedAt: Date.now() - 60_000 } });
  await state.put("agent_jobs", { id: "job-south", owner: "open", ttlMs: 600_000, data: { agentId: "visit-summary", status: "queued", queuedAt: Date.now() } });
  await temp.store.snapshot("scheduled");
  // This deployment is configured for clinic "north" (clinicEnv), so the binding check fails closed.
  const provider = await startOidcProvider({ subject: "oidc|admin-1" });
  const app = await serve(createApp({ dataStore: temp.store, state, metrics: createMetrics(), catalogManifest: CATALOG, env: metricsEnv(provider.issuer), allowLoopbackOIDCForTests: true }));
  t.after(async () => { await app.close(); await provider.close(); });

  assert.equal((await call(app.base, "/api/patients", { headers: machine(TOKENS.read) })).status, 503, "the misbound volume is not served");
  for (let i = 0; i < 3; i++) {
    const scraped = await call(app.base, "/api/metrics", { headers: machine(METRICS_TOKEN) });
    assert.equal(scraped.status, 200, "the scrape credential still sees process counters");
    const text = scraped.body;
    assert.ok(sample(text, 'vet_http_requests_total{method="GET",route="unmatched",status="503"}') >= 1, "the refusals are visible");
    for (const family of ["vet_approval_queue_depth", "vet_approval_queue_oldest_age_seconds", "vet_agent_jobs", "vet_snapshot_age_seconds", "vet_archive_backlog_events"]) {
      assert.ok(!new RegExp(`^${family}(\\{| )`, "m").test(text), `no ${family} from the other clinic's volume`);
    }
    assert.equal(sample(text, 'vet_metrics_source_up{source="clinic_binding"}'), 0);
    for (const source of ["approvals", "jobs", "snapshots"]) assert.equal(sample(text, `vet_metrics_source_up{source="${source}"}`), 0, `${source} is not read`);
    assert.doesNotMatch(text, /south|SYN-PATIENT-7781/);
  }
});

test("OBS-01 integration AC1: a hanging clinic binding check is bounded and coalesced across scrapes", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  let checks = 0;
  const dataStore = { ...temp.store, bindClinic: () => { checks += 1; return new Promise(() => {}); } };
  const provider = await startOidcProvider({ subject: "oidc|admin-1" });
  const app = await serve(createApp({ dataStore, state: createMemoryState(), metrics: createMetrics(), catalogManifest: CATALOG,
    env: { ...metricsEnv(provider.issuer), VET_METRICS_SOURCE_TIMEOUT_MS: "100" }, allowLoopbackOIDCForTests: true }));
  t.after(async () => { await app.close(); await provider.close(); });
  for (let i = 0; i < 5; i++) {
    const started = Date.now();
    const scraped = await call(app.base, "/api/metrics", { headers: machine(METRICS_TOKEN) });
    assert.equal(scraped.status, 200);
    assert.ok(Date.now() - started < 2000, "the binding check is bounded by the source timeout");
    assert.equal(sample(scraped.body, 'vet_metrics_source_up{source="clinic_binding"}'), 0);
    assert.ok(!/^vet_approval_queue_depth /m.test(scraped.body));
  }
  assert.equal(checks, 1, "one pending binding check is shared by every later scrape");
});

test("OBS-01 integration AC1 (PostgreSQL 16): stateStats aggregates, pool state and retry counters from the real authority", { skip: !process.env.VET_PG_TEST_URL && "VET_PG_TEST_URL not set" }, async (t) => {
  const { postgresFactory } = await import("./storage-contract/postgresFactory.js");
  const { authority } = await postgresFactory(t);
  const state = createDurableState({ authority });
  const at = Date.now();
  await state.put("pending_approvals", { id: "syn-proposal-1", owner: "syn-session-4410", ttlMs: 600_000, data: { tool: "upsert_patient", proposedAt: at - 90_000 } });
  await state.put("pending_approvals", { id: "syn-proposal-2", owner: "syn-session-4410", ttlMs: 600_000, data: { tool: "upsert_patient" } });
  await state.put("pending_approvals", { id: "syn-proposal-3", owner: "syn-session-4410", ttlMs: 1, data: { tool: "upsert_patient", proposedAt: at - 999_000 } });
  for (const [id, status] of [["j1", "queued"], ["j2", "queued"], ["j3", "deferred"], ["j4", "SYN-PATIENT-7781"]]) {
    await state.put("agent_jobs", { id, owner: "open", ttlMs: 600_000, data: { agentId: "visit-summary", status, queuedAt: at } });
  }
  await new Promise((resolve) => setTimeout(resolve, 20));

  const stats = await authority.read(async (tx) => ({
    approvals: await tx.stateStats("pending_approvals", { now: await tx.now(), oldest: "proposedAt" }),
    jobs: await tx.stateStats("agent_jobs", { now: await tx.now(), groupBy: "status" }),
  }));
  assert.equal(stats.approvals.total, 2, "the expired row is not in the live queue");
  assert.equal(stats.approvals.oldest, at - 90_000, "rows without proposedAt count toward depth only");
  assert.deepEqual(stats.jobs.groups, { queued: 2, deferred: 1, "SYN-PATIENT-7781": 1 });
  await assert.rejects(authority.read((tx) => tx.stateStats("agent_jobs", { groupBy: "owner" })), /field/);

  const text = renderExposition(await collectOperationalGauges({ authority, timeoutMs: 2000, now: () => at }));
  assert.equal(sample(text, "vet_approval_queue_depth"), 2);
  assert.equal(sample(text, 'vet_agent_jobs{state="queued"}'), 2);
  assert.equal(sample(text, 'vet_agent_jobs{state="other"}'), 1);
  assert.equal(sample(text, 'vet_metrics_source_up{source="database"}'), 1);
  assert.equal(sample(text, 'vet_db_pool_connections{state="max"}'), 2, "the factory pool's max");
  assert.ok(sample(text, 'vet_db_pool_connections{state="total"}') >= 0);
  assert.equal(sample(text, 'vet_db_transaction_retries_total{reason="serialization"}'), 0, "a measured zero on PostgreSQL");
  assert.equal(sample(text, 'vet_db_transaction_retries_total{reason="deadlock"}'), 0);
  assertNoSynthetic(text);
});
