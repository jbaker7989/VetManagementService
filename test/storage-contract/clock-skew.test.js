// #178 HA-02 contract (K2): two app clients on ONE PostgreSQL database whose host clocks are 5 minutes slow and 5 minutes
// fast. Leases, sessions, job claims and approval expiry follow the database clock, so neither client ever sees two
// lease holders, expires the other's session early or claims a job the other still holds. Synthetic data only.
// PostgreSQL cases need VET_PG_TEST_URL; the SQLite case shows the host clock is still used (one host by design).
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createStore } from "../../lib/store.js";
import { createDurableState } from "../../lib/durableState.js";
import { createSessionRegistry } from "../../lib/sessionRegistry.js";
import { createPendingStore } from "../../lib/pendingStore.js";
import { createApprovalGate } from "../../lib/approvalGate.js";
import { createWorkflowAudit } from "../../lib/workflowAudit.js";
import { createAgentJobs } from "../../lib/agents/jobs.js";
import { postgresFactory } from "./postgresFactory.js";
import { sqliteFactory } from "./sqliteFactory.js";
import { evaluationGate, recordEvidence } from "../helpers/specialistEvidence.js";

const MINUTE = 60_000;
const SLOW = -5 * MINUTE;
const FAST = 5 * MINUTE;
const realNow = Date.now.bind(Date);
const clockAt = (offset) => () => realNow() + offset;
const ADMIN = { type: "staff", id: "admin-1", clinicId: null, role: "admin" };
const DESK = { type: "staff", id: "desk-1", clinicId: null, role: "staff" };
const EXEC = { type: "system", id: "agent", clinicId: null, role: "service" };
const PATIENT = { id: "p-1", name: "Rex", species: "dog", breed: "mixed", weightKg: 20, owner: { name: "Sam Lee", phone: "555-0100", email: "sam@example.test" } };
const VISIT = { id: "v-1", patientId: "p-1", status: "in-treatment", reasonForVisit: "Limping on left hind leg", diagnosis: "Osteoarthritis", assignedVeterinarian: "Dr. Priya Nair",
  treatmentLog: [{ timestamp: "2026-12-20T10:00:00.000Z", performedBy: "Dr. Priya Nair", note: "Full exam, joint palpated" }], costs: [], totalCost: 0,
  medications: [], followUp: { scheduled: false, date: null, reason: null } };
const SUMMARY = { reason: "Rex was limping on his left hind leg.", findings: "The vet examined Rex and found osteoarthritis.", treatment: "Rex had a full exam.", whenToCall: "Call us if Rex stops eating or seems worse." };

// lib/store.js reads the process clock; run one client's call with its host clock skewed (calls never overlap here).
async function onHost(offset, work) {
  const original = Date.now;
  Date.now = clockAt(offset);
  try { return await work(); } finally { Date.now = original; }
}

// Two clients: their own authority (own pool) on the same schema, their own store and durable state.
async function twoClients(t) {
  const fixture = await postgresFactory(t);
  const client = (authority, offset) => {
    const store = createStore({ patientsPath: path.join(fixture.directory, "patients.json"), visitsPath: path.join(fixture.directory, "visits.json"), authority });
    const now = clockAt(offset);
    const state = createDurableState({ authority, now });
    return { authority, store, now, state, offset, run: (work) => onHost(offset, work) };
  };
  return { fixture, slow: client(fixture.authority, SLOW), fast: client(fixture.make(), FAST) };
}

const pg = process.env.VET_PG_TEST_URL;
if (pg) {
  test("HA-02 contract (PostgreSQL): t.now() is the database clock, ignores the host clock, and a retried transaction reads it again", async (t) => {
    const { fixture, fast } = await twoClients(t);
    const database = Number((await fixture.pool.query("SELECT (extract(epoch from clock_timestamp()) * 1000)::bigint AS now")).rows[0].now);
    const seen = await fast.run(() => fast.authority.read(async (tx) => await tx.now()));
    assert.equal(fast.authority.clockSource, "database");
    assert.ok(Math.abs(seen - database) < 5_000, "the database time, not the +5 minute host");
    const attempts = [];
    await fast.authority.write(async (tx) => {
      attempts.push(await tx.now());
      if (attempts.length === 1) { await sleep(25); throw Object.assign(new Error("synthetic serialization failure"), { code: "40001" }); }
    });
    assert.equal(attempts.length, 2);
    assert.ok(attempts[1] >= attempts[0] + 20, "the retry has a fresh handle and a fresh database time");
  });

  test("HA-02 contract (PostgreSQL): leases never have two holders across -5 and +5 minute hosts", async (t) => {
    const { slow, fast } = await twoClients(t);
    // The slow host takes a 60 s lease; the fast host (whose clock is already 10 minutes ahead) cannot take it.
    const held = await slow.run(() => slow.store.leaseTransaction((h) => h.acquire("run", "run-1", 60_000)));
    await assert.rejects(fast.run(() => fast.store.leaseTransaction((h) => h.acquire("run", "run-1", 60_000))), (error) => error.code === "LEASE_HELD");
    assert.equal(await fast.run(() => fast.store.leaseTransaction((h) => h.recover("run", "run-1"))), false, "a live lease is not recoverable");
    assert.equal(await fast.run(() => fast.store.leaseTransaction((h) => h.status("run", "run-1"))), "live");
    assert.deepEqual(await fast.run(() => fast.store.leaseTransaction((h) => h.expired("run"))), [], "the sweep sees nothing expired");
    await slow.run(() => slow.store.leaseTransaction((h) => h.check(held)));
    // And the other way round: the fast host's lease is not stolen by the slow host, and it can renew it.
    const fastHeld = await fast.run(() => fast.store.leaseTransaction((h) => h.acquire("run", "run-2", 60_000)));
    await assert.rejects(slow.run(() => slow.store.leaseTransaction((h) => h.acquire("run", "run-2", 60_000))), (error) => error.code === "LEASE_HELD");
    const renewed = await fast.run(() => fast.store.leaseTransaction((h) => h.renew(fastHeld, 60_000)));
    assert.ok(Math.abs(renewed - (realNow() + 60_000)) < 10_000, "the deadline is on database time, not the fast host");
    // A short lease expires by database time for both hosts.
    const short = await fast.run(() => fast.store.leaseTransaction((h) => h.acquire("run", "run-3", 50)));
    await sleep(120);
    assert.equal(await slow.run(() => slow.store.leaseTransaction((h) => h.recover("run", "run-3"))), true);
    await assert.rejects(fast.run(() => fast.store.leaseTransaction((h) => h.check(short))), (error) => error.code === "LEASE_FENCED");
  });

  test("HA-02 contract (PostgreSQL): a session created on one host is not expired early by the other", async (t) => {
    const { slow, fast } = await twoClients(t);
    // Staff sessions and OIDC states as lib/staffOidc.js stores them: a deadline on the creator's own clock.
    await slow.state.put("staff_sessions", { id: "staff-1", data: { actor: DESK }, expiresAt: slow.now() + 2 * MINUTE });
    await fast.state.put("oidc_states", { id: "oidc-1", data: { nonce: "n" }, expiresAt: fast.now() + 2 * MINUTE });
    assert.ok(await fast.state.get("staff_sessions", "staff-1"), "the +5 host still sees the slow host's 2-minute session");
    assert.ok(await slow.state.get("oidc_states", "oidc-1"));
    assert.ok(await fast.state.take("oidc_states", "oidc-1"), "the callback on another host can take the state once");
    assert.equal(await fast.state.sweep() >= 0, true);
    assert.ok(await slow.state.get("staff_sessions", "staff-1"), "the fast host's sweep removed nothing early");
    // Chat sessions through the real registry, each client on its own host clock.
    const slowSessions = createSessionRegistry({ idleMs: 2 * MINUTE, now: slow.now, state: slow.state });
    const fastSessions = createSessionRegistry({ idleMs: 2 * MINUTE, now: fast.now, state: fast.state });
    const id = await slowSessions.issue();
    assert.equal(await fastSessions.has(id), true);
    assert.equal(await fastSessions.touch(id), true);
    assert.equal(await slowSessions.has(id), true);
    const stored = await fast.authority.read(async (tx) => await tx.getState("chat_sessions", id));
    assert.ok(Math.abs(stored.expiresAt - (realNow() + 2 * MINUTE)) < 10_000, "stored on database time");
  });

  test("HA-02 contract (PostgreSQL): a job leased by one host is not claimed by the other before the database-time lease ends", async (t) => {
    const { slow, fast } = await twoClients(t);
    await slow.run(async () => {
      await slow.store.setAgentState("visit-summary", "on", { actor: ADMIN, reason: "testing" });
      const { id: patientId, ...patient } = PATIENT;
      const created = await slow.store.upsertPatient(patient, { source: "ui", actor: DESK });
      const { id: visitId, ...visit } = VISIT;
      const opened = await slow.store.upsertVisit({ ...visit, patientId: created.id }, { source: "ui", actor: DESK });
      await slow.store.upsertVisit({ id: opened.id, status: "closed" }, { source: "ui", actor: DESK });
      // #163: visit-summary evidence is recorded before any worker or the timed claim, dated on the slow (earliest) host.
      await recordEvidence(slow.store, ["visit-summary"]);
    });
    const slowGate = await slow.run(() => evaluationGate(slow.store));
    const fastGate = await fast.run(() => evaluationGate(fast.store));
    let hung = false;
    const workerFor = (client, evaluation, runModel) => {
      const workflow = createWorkflowAudit({ dataStore: client.store, executor: EXEC });
      const gate = createApprovalGate({ store: client.store, state: client.state, workflow, now: client.now });
      t.after(() => gate.cancelAll().catch(() => {}));
      return createAgentJobs({ evaluation, store: client.store, state: client.state, approvals: gate, workflow, roster: { list: async () => [] }, feeSchedule: async () => [],
        env: { VET_CLINIC_LOCATION: "1 Test St" }, now: client.now, runModel });
    };
    const slowWorker = workerFor(slow, slowGate, () => { hung = true; return new Promise(() => {}); });
    const fastWorker = workerFor(fast, fastGate, async () => JSON.stringify(SUMMARY));
    slow.run(() => slowWorker.runOnce()).catch(() => {});
    for (const deadline = realNow() + 5_000; !hung && realNow() < deadline;) await sleep(10);
    assert.equal(hung, true, "the slow host claimed the queued job (queued on database time)");
    assert.equal(await fast.run(() => fastWorker.runOnce()), false, "the +5 host cannot take a job whose lease is live on database time");
    const [job] = (await fast.state.list("agent_jobs", { owner: "open" })).map((row) => row.data);
    assert.equal(job.status, "running");
    assert.equal(job.attempts, 1);
    assert.ok(job.leaseUntil > realNow() + 4 * MINUTE, "leaseUntil is the database time of the claim plus the lease");
    assert.equal((await fast.run(() => fastWorker.liveRunIds())).size, 1, "startup recovery on the other host leaves the run open");
  });

  test("HA-02 contract (PostgreSQL): approval expiry follows database time", async (t) => {
    const { slow, fast } = await twoClients(t);
    const slowPending = createPendingStore({ ttlMs: 2 * MINUTE, maxPerSession: 5, state: slow.state, table: "pending_approvals", now: slow.now });
    const fastPending = createPendingStore({ ttlMs: 2 * MINUTE, maxPerSession: 5, state: fast.state, table: "pending_approvals", now: fast.now });
    const workflow = createWorkflowAudit({ dataStore: fast.store, executor: EXEC });
    const fastGate = createApprovalGate({ store: fast.store, state: fast.state, workflow, now: fast.now });
    t.after(() => fastGate.cancelAll().catch(() => {}));
    const id = await slowPending.add("session-1", { tool: "upsert_visit" });
    assert.equal(await fastGate.sweepExpired(), 0);
    assert.ok(await fastPending.get(id), "a 2-minute proposal from the slow host is not expired by the +5 host's sweep");
    // A 1 s proposal from the fast host expires after 1 s of database time, even on the slow host.
    const short = await fastPending.add("session-2", { tool: "upsert_visit" }, { ttl: 1_000 });
    assert.ok(await slowPending.get(short), "live at first, even though the slow host is 5 minutes behind");
    await sleep(1_300);
    assert.equal(await slowPending.get(short), null);
    const taken = await slowPending.takeExpired();
    assert.deepEqual(taken.map((entry) => entry.id), [short]);
    assert.ok(await fastPending.get(id), "the long proposal is still pending");
  });
} else {
  test("HA-02 clock-skew contract skipped: set VET_PG_TEST_URL to run the two-client PostgreSQL cases", { skip: true }, () => {});
}

test("HA-02 contract (SQLite): one host by design, so the host clock is still used", async (t) => {
  const { authority } = await sqliteFactory(t);
  assert.equal(authority.clockSource, "host");
  const seen = await onHost(FAST, () => authority.read(async (tx) => await tx.now()));
  assert.ok(seen >= realNow() + FAST - 5_000, "t.now() is Date.now() on SQLite");
  const slow = createDurableState({ authority, now: clockAt(SLOW) });
  const fast = createDurableState({ authority, now: clockAt(FAST) });
  await slow.put("staff_sessions", { id: "s", data: {}, expiresAt: clockAt(SLOW)() + 2 * MINUTE });
  assert.equal(await fast.get("staff_sessions", "s"), null, "two hosts on one SQLite volume would disagree: unsupported");
  assert.ok(await slow.get("staff_sessions", "s"), "the stored deadline is the creator's host time, unchanged");
});
