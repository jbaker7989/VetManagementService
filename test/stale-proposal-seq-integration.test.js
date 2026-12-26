// #151 integration: the real approval gate, durable approval state and the real store on SQLite and (with
// VET_PG_TEST_URL) PostgreSQL 16. The save clock is frozen, so two edits of one record share one updatedAt; only the
// protected revision sequence tells them apart. Every test has its own clinic directory or PostgreSQL schema.
// Synthetic data only. (#217 owns test/durable-state-*.test.js; these restart checks live here on purpose.)
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createDurableState } from "../lib/durableState.js";
import { commitIntake, planIntake } from "../lib/intake.js";
import { createStore } from "../lib/store.js";
import { createTempStore, TEST_CLINIC_LOCATION } from "./helpers/app.js";
import { postgresFactory } from "./storage-contract/postgresFactory.js";

const FROZEN = Date.parse("2026-12-26T09:30:00.000Z");
const SEED_AT = "2026-12-01T08:00:00.000Z";
const seedPatients = () => [{ id: "p-0001", name: "Synthetic Rex", species: "dog", owner: { name: "Synthetic Owner", phone: "555-0100" }, updatedAt: SEED_AT }];
const seedVisits = () => [{ id: "v-0001", patientId: "p-0001", status: "checked-in", diagnosis: "Seed", updatedAt: SEED_AT }];

// Each adapter gives a store, a second live store on the same authority ("another process") and a restart.
const ADAPTERS = {
  SQLite: async (t) => {
    const temp = await createTempStore({ patients: seedPatients(), visits: seedVisits() });
    const open = () => createStore({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath, clinicLocation: TEST_CLINIC_LOCATION });
    const extra = [];
    t.after(async () => { for (const store of extra) await store.close(); await temp.close(); });
    return { store: temp.store, open: () => { const store = open(); extra.push(store); return store; } };
  },
  ...(process.env.VET_PG_TEST_URL ? { PostgreSQL: async (t) => {
    const { authority, directory, make } = await postgresFactory(t);
    const open = (auth) => createStore({ patientsPath: path.join(directory, "patients.json"), visitsPath: path.join(directory, "visits.json"),
      authority: auth, clinicLocation: TEST_CLINIC_LOCATION });
    const store = open(authority);
    // A PostgreSQL schema starts empty, so the records are seeded with ordinary saves.
    const patient = await store.upsertPatient({ name: "Synthetic Rex", species: "dog", owner: { name: "Synthetic Owner", phone: "555-0100" } });
    await store.upsertVisit({ patientId: patient.id, status: "checked-in", diagnosis: "Seed" });
    return { store, open: () => open(make()) };
  } } : {}),
};

const gateFor = (store) => createApprovalGate({ store, state: createDurableState({ authority: store.authority }), timeoutMs: 60000, diagnostics: () => {} });
const firstPatient = async (store) => (await store.listPatients())[0];
const firstVisit = async (store) => (await store.listVisits())[0];

async function queued(gate, sessionId) {
  for (let i = 0; i < 1000; i++) {
    const [proposal] = await gate.list(sessionId);
    if (proposal) { await gate.whenRecorded(proposal.id); return proposal; }
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("proposal was not queued");
}

const conflict = (error) => error?.code === "PROPOSAL_CONFLICT";
const actions = async (store, action) => (await store.listAuditEvents()).filter((event) => event.action === action);

for (const [adapter, setup] of Object.entries(ADAPTERS)) {
  test(`integration (${adapter}): AC3 two visit saves in one frozen millisecond, then the proposal based on the first conflicts`, async (t) => {
    const { store } = await setup(t);
    t.mock.timers.enable({ apis: ["Date"], now: FROZEN });
    const gate = gateFor(store);
    t.after(() => gate.releaseLocal());
    const visit = await firstVisit(store);
    const editA = await store.upsertVisit({ id: visit.id, diagnosis: "Edit A" }, { source: "ui" });
    const outcome = gate.propose("s1", "upsert_visit", { id: visit.id, diagnosis: "Proposed" }, "chat");
    const proposal = await queued(gate, "s1");
    const editB = await store.upsertVisit({ id: visit.id, diagnosis: "Edit B" }, { source: "ui" });
    assert.equal(editB.updatedAt, editA.updatedAt, "the frozen clock gives both edits the same updatedAt");
    const updatesBefore = (await actions(store, "visit.update")).length;

    await assert.rejects(gate.approve("s1", proposal.id), conflict);
    const result = await outcome;
    assert.equal(result.code, "conflict");
    assert.equal((await firstVisit(store)).diagnosis, "Edit B", "the newer edit survives");
    assert.equal((await actions(store, "visit.update")).length, updatesBefore, "no change event for the stale proposal");
    assert.equal((await actions(store, "approval.conflict")).filter((event) => event.target.id === proposal.id).length, 1);
    const terminals = (await actions(store, "workflow.proposal_terminal")).filter((event) => event.target?.id === proposal.id);
    assert.deepEqual(terminals.map((event) => [event.metadata.terminal, event.metadata.reason]), [["failed", "conflict"]], "one terminal outcome");
  });

  test(`integration (${adapter}): AC1 a patient proposal conflicts when another live store saves in the same millisecond`, async (t) => {
    const { store, open } = await setup(t);
    t.mock.timers.enable({ apis: ["Date"], now: FROZEN });
    const other = open();
    const gate = gateFor(store);
    t.after(() => gate.releaseLocal());
    const patient = await firstPatient(store);
    await store.upsertPatient({ id: patient.id, owner: { phone: "555-0101" } });
    const outcome = gate.propose("s1", "upsert_patient", { id: patient.id, owner: { phone: "555-0150" } }, "chat");
    const proposal = await queued(gate, "s1");
    await other.upsertPatient({ id: patient.id, owner: { phone: "555-0199" } }, { source: "ui" }); // "another process"
    const updates = (await actions(store, "patient.update")).length;
    await assert.rejects(gate.approve("s1", proposal.id), conflict);
    assert.equal((await outcome).code, "conflict");
    assert.equal((await store.findPatient({ id: patient.id })).owner.phone, "555-0199");
    assert.equal((await actions(store, "patient.update")).length, updates, "the audit history gained no change event");
  });

  test(`integration (${adapter}): AC1 the bulk upload row check also catches a same-millisecond edit`, async (t) => {
    const { store } = await setup(t);
    t.mock.timers.enable({ apis: ["Date"], now: FROZEN });
    const patient = await firstPatient(store);
    await store.upsertPatient({ id: patient.id, owner: { phone: "555-0101" } });
    const plan = await planIntake(store, [{ id: patient.id, name: patient.name, species: "dog", owner: { name: patient.owner.name, phone: "555-0123" } }]);
    // A staff edit lands right after the row's read and before its write, in the same millisecond.
    let raced = false;
    const racing = new Proxy(store, { get(target, key) {
      const value = target[key];
      if (key !== "findVersion" && key !== "findPatient") return typeof value === "function" ? value.bind(target) : value;
      return async (...args) => {
        const found = await value.apply(target, args);
        if (!raced) { raced = true; await target.upsertPatient({ id: patient.id, owner: { phone: "555-0199" } }, { source: "ui" }); }
        return found;
      };
    } });
    const summary = await commitIntake(racing, plan, { source: "intake" }, { checkedRows: [1], log: () => {} });
    assert.equal(summary.updated, 0, "the row was not saved over the newer edit");
    assert.match(JSON.stringify(summary.rejected), /changed since preview/);
    assert.equal((await store.findPatient({ id: patient.id })).owner.phone, "555-0199");
  });

  test(`integration (${adapter}): AC1 a whole-state restore in the same millisecond makes a pending proposal conflict`, async (t) => {
    const { store } = await setup(t);
    t.mock.timers.enable({ apis: ["Date"], now: FROZEN });
    const gate = gateFor(store);
    t.after(() => gate.releaseLocal());
    const visit = await firstVisit(store);
    await store.upsertVisit({ id: visit.id, diagnosis: "Snapshot value" });
    const snapshot = { patients: await store.listPatients(), visits: await store.listVisits() };
    await store.upsertVisit({ id: visit.id, diagnosis: "Edit B" }); // same millisecond as the snapshot's record
    const outcome = gate.propose("s1", "upsert_visit", { id: visit.id, diagnosis: "Proposed" }, "chat");
    const proposal = await queued(gate, "s1");
    await store.restoreState({ snapshotId: "synthetic-restore", ...snapshot });
    const restored = await firstVisit(store);
    assert.equal(restored.updatedAt, snapshot.visits[0].updatedAt, "the restored record has the same updatedAt as the proposal's base");
    await assert.rejects(gate.approve("s1", proposal.id), conflict);
    assert.equal((await outcome).code, "conflict");
    assert.equal((await firstVisit(store)).diagnosis, "Snapshot value", "the restored value survives");
  });

  test(`integration (${adapter}): AC2 a legacy pending row (updatedAt only) survives a restart and still compares by updatedAt`, async (t) => {
    const { store, open } = await setup(t);
    t.mock.timers.enable({ apis: ["Date"], now: FROZEN });
    const gate = gateFor(store);
    const visit = await firstVisit(store);
    const stale = gate.propose("s1", "upsert_visit", { id: visit.id, diagnosis: "Legacy stale" }, "chat");
    const staleProposal = await queued(gate, "s1");
    const fresh = gate.propose("s2", "upsert_patient", { id: (await firstPatient(store)).id, name: "Legacy fresh" }, "chat");
    const freshProposal = await queued(gate, "s2");
    // Rewrite both stored rows to the pre-#151 shape, exactly as an earlier release stored them.
    const state = createDurableState({ authority: store.authority });
    for (const id of [staleProposal.id, freshProposal.id]) {
      const row = await state.get("pending_approvals", id);
      assert.equal(typeof row.data.baseVersion.revisionSeq, "number", "the new release records the sequence");
      const { revisionSeq, ...legacy } = row.data.baseVersion;
      await state.update("pending_approvals", id, { ...row.data, baseVersion: legacy });
    }
    await gate.releaseLocal();
    await Promise.all([stale, fresh]);

    t.mock.timers.setTime(FROZEN + 1000); // a later edit gets a later updatedAt: the legacy comparison sees it
    const restarted = open();
    const later = gateFor(restarted);
    t.after(() => later.releaseLocal());
    await restarted.upsertVisit({ id: visit.id, diagnosis: "Newer" }, { source: "ui" });
    await assert.rejects(later.approve("s1", staleProposal.id), conflict, "a legacy row still conflicts on updatedAt");
    assert.equal((await firstVisit(restarted)).diagnosis, "Newer");
    assert.equal(await later.approve("s2", freshProposal.id), true, "an unchanged record approves from a legacy row");
    assert.equal((await firstPatient(restarted)).name, "Legacy fresh");
  });

  test(`integration (${adapter}): AC2 a new-shape pending row survives a restart and still catches a same-millisecond edit`, async (t) => {
    const { store, open } = await setup(t);
    t.mock.timers.enable({ apis: ["Date"], now: FROZEN });
    const gate = gateFor(store);
    const visit = await firstVisit(store);
    await store.upsertVisit({ id: visit.id, diagnosis: "Edit A" });
    const outcome = gate.propose("s1", "upsert_visit", { id: visit.id, diagnosis: "Proposed" }, "chat");
    const proposal = await queued(gate, "s1");
    await gate.releaseLocal();
    await outcome;

    const restarted = open();
    const later = gateFor(restarted);
    t.after(() => later.releaseLocal());
    assert.equal((await later.list("s1")).length, 1, "the proposal is still pending after the restart");
    await restarted.upsertVisit({ id: visit.id, diagnosis: "Edit B" });
    await assert.rejects(later.approve("s1", proposal.id), conflict);
    assert.equal((await firstVisit(restarted)).diagnosis, "Edit B");
  });
}

test("integration (SQLite): AC2 a record seeded before the revision log is versioned as sequence 0 and its first save conflicts", async (t) => {
  const { store } = await ADAPTERS.SQLite(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(SEED_AT) }); // the seed's own millisecond
  const gate = gateFor(store);
  t.after(() => gate.releaseLocal());
  const visit = await firstVisit(store);
  assert.equal((await store.findVersion("visits", { id: visit.id })).revisionSeq, 0);
  const outcome = gate.propose("s1", "upsert_visit", { id: visit.id, diagnosis: "Proposed" }, "chat");
  const proposal = await queued(gate, "s1");
  const saved = await store.upsertVisit({ id: visit.id, diagnosis: "First save" });
  assert.equal(saved.updatedAt, SEED_AT, "the first save has the seeded updatedAt");
  await assert.rejects(gate.approve("s1", proposal.id), conflict);
  assert.equal((await outcome).code, "conflict");
  assert.equal((await firstVisit(store)).diagnosis, "First save");
});

if (!process.env.VET_PG_TEST_URL) {
  test("integration (PostgreSQL) skipped: set VET_PG_TEST_URL to run the #151 checks on PostgreSQL 16", { skip: true }, () => {});
}
