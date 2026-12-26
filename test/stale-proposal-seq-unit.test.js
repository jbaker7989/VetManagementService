// #151 unit: a proposal's base version carries the record's latest protected revision sequence (revisionSeq), read with
// the record itself, and the store compares it in the save transaction. Legacy timestamp-only versions still compare by
// updatedAt, and the append-only visit rule is unchanged. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createTempStore } from "./helpers/app.js";

const FROZEN = Date.parse("2026-12-26T09:00:00.000Z");
const PATIENT = { id: "p-0001", name: "Rex", species: "dog", owner: { name: "Owner" }, updatedAt: "2026-12-01T10:00:00.000Z" };
const VISIT = { id: "v-0001", patientId: "p-0001", status: "checked-in", updatedAt: "2026-12-01T11:00:00.000Z" };

// A store double whose versioned read returns the record and its revision sequence together.
function doubles({ revisionSeq = 7 } = {}) {
  const applied = [], reads = [];
  const records = { patients: PATIENT, visits: VISIT };
  const apply = async (params, context) => { applied.push({ params, context }); return { id: params.id ?? "new-1", ...params }; };
  const store = {
    findPatient: async ({ id }) => (id === PATIENT.id ? structuredClone(PATIENT) : null),
    listVisits: async () => [structuredClone(VISIT)],
    findVersion: async (collection, { id }) => {
      reads.push([collection, id]);
      return records[collection]?.id === id ? { record: structuredClone(records[collection]), revisionSeq } : null;
    },
    upsertPatient: apply, upsertVisit: apply,
    appendAuditEvent: async () => ({ eventId: "audit" }),
  };
  const workflow = { executor: { type: "system", id: "agent-executor" }, proposal: async () => ({ eventId: "p" }), proposalTerminal: async () => {} };
  return { store, workflow, applied, reads };
}

async function proposeAndApprove(gate, tool, params) {
  const outcome = gate.propose("s1", tool, params, "chat");
  let queued;
  for (let i = 0; i < 400 && !(queued = (await gate.list("s1"))[0]); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  await gate.whenRecorded(queued.id);
  await gate.approve("s1", queued.id);
  return outcome;
}

test("unit: an update proposal records revisionSeq from the same versioned read as its record", async () => {
  for (const [tool, params, collection, record] of [
    ["upsert_patient", { id: PATIENT.id, name: "Rex II" }, "patients", PATIENT],
    ["upsert_visit", { id: VISIT.id, diagnosis: "Otitis" }, "visits", VISIT],
  ]) {
    const d = doubles({ revisionSeq: 7 });
    const gate = createApprovalGate({ store: d.store, workflow: d.workflow });
    assert.equal((await proposeAndApprove(gate, tool, params)).approved, true);
    assert.deepEqual(d.reads, [[collection, record.id]], `${tool} reads through findVersion`);
    assert.deepEqual(d.applied[0].context.baseVersion, { collection, id: record.id, updatedAt: record.updatedAt, revisionSeq: 7 });
  }
});

test("unit: a new-record proposal keeps the { id: null } shape with no revisionSeq", async () => {
  const d = doubles();
  const gate = createApprovalGate({ store: d.store, workflow: d.workflow });
  assert.equal((await proposeAndApprove(gate, "upsert_patient", { name: "Newcomer", species: "cat" })).approved, true);
  assert.deepEqual(d.applied[0].context.baseVersion, { collection: "patients", id: null });
});

test("unit: the store reads a record and its revision sequence together; a never-revised record has sequence 0", async (t) => {
  const temp = await createTempStore({ patients: [structuredClone(PATIENT)], visits: [structuredClone(VISIT)] });
  t.after(() => temp.close());
  const { store } = temp;
  assert.deepEqual(await store.findVersion("patients", { id: PATIENT.id }), { record: await store.findPatient({ id: PATIENT.id }), revisionSeq: 0 },
    "a record imported before the revision log has no revision yet");
  assert.equal(await store.findVersion("visits", { id: "v-9999" }), null);
  await store.upsertVisit({ id: VISIT.id, diagnosis: "First" });
  const first = await store.findVersion("visits", { id: VISIT.id });
  await store.upsertPatient({ id: PATIENT.id, name: "Rex II" });
  assert.equal((await store.findVersion("visits", { id: VISIT.id })).revisionSeq, first.revisionSeq, "another record's save does not move this one");
  await store.upsertVisit({ id: VISIT.id, diagnosis: "Second" });
  assert.ok((await store.findVersion("visits", { id: VISIT.id })).revisionSeq > first.revisionSeq, "each save of the record moves it");
  const byName = await store.findVersion("patients", { name: "rex ii", ownerName: "Owner" });
  assert.equal(byName.record.id, PATIENT.id, "the bulk upload's name lookup is supported too");
  assert.ok(byName.revisionSeq > 0);
});

test("unit: the store compares revisionSeq, accepts the legacy updatedAt-only shape and refuses a malformed sequence", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: FROZEN });
  const temp = await createTempStore({ patients: [structuredClone(PATIENT)], visits: [structuredClone(VISIT)] });
  t.after(() => temp.close());
  const { store } = temp;
  await store.upsertVisit({ id: VISIT.id, diagnosis: "Edit A" });
  const base = await store.findVersion("visits", { id: VISIT.id });
  const version = { collection: "visits", id: VISIT.id, updatedAt: base.record.updatedAt, revisionSeq: base.revisionSeq };
  await store.upsertVisit({ id: VISIT.id, diagnosis: "Edit B" }); // same millisecond: updatedAt is unchanged
  assert.equal((await store.findVersion("visits", { id: VISIT.id })).record.updatedAt, version.updatedAt);

  await assert.rejects(store.upsertVisit({ id: VISIT.id, diagnosis: "Stale" }, { baseVersion: version }),
    (error) => error.code === "PROPOSAL_CONFLICT" && error.status === 409, "the sequence catches the same-millisecond edit");
  assert.equal((await store.listVisits())[0].diagnosis, "Edit B", "the newer edit survives");

  // Legacy pending rows (no revisionSeq) keep the #34 comparison by updatedAt.
  const legacy = { collection: "visits", id: VISIT.id, updatedAt: version.updatedAt };
  const saved = await store.upsertVisit({ id: VISIT.id, diagnosis: "Legacy" }, { baseVersion: legacy });
  assert.equal(saved.diagnosis, "Legacy", "a legacy version with a matching updatedAt still saves");
  await assert.rejects(store.upsertVisit({ id: VISIT.id, diagnosis: "x" }, { baseVersion: { ...legacy, updatedAt: "2026-01-01T00:00:00.000Z" } }),
    (error) => error.code === "PROPOSAL_CONFLICT", "a legacy version with another updatedAt conflicts");

  // A current sequence still needs a matching updatedAt (both are compared).
  const current = await store.findVersion("visits", { id: VISIT.id });
  await assert.rejects(store.upsertVisit({ id: VISIT.id, diagnosis: "x" },
    { baseVersion: { collection: "visits", id: VISIT.id, updatedAt: "2026-01-01T00:00:00.000Z", revisionSeq: current.revisionSeq } }),
  (error) => error.code === "PROPOSAL_CONFLICT");
  assert.equal((await store.upsertVisit({ id: VISIT.id, diagnosis: "Current" },
    { baseVersion: { collection: "visits", id: VISIT.id, updatedAt: current.record.updatedAt, revisionSeq: current.revisionSeq } })).diagnosis, "Current");

  for (const revisionSeq of [-1, 1.5, "3", null, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(store.upsertVisit({ id: VISIT.id, diagnosis: "x" }, { baseVersion: { ...legacy, revisionSeq } }), /Invalid baseVersion/,
      `revisionSeq ${String(revisionSeq)} is refused, never ignored`);
  }
});

test("unit: an append-only visit proposal still skips the comparison and keeps its re-checks", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: FROZEN });
  const temp = await createTempStore({ patients: [structuredClone(PATIENT)], visits: [structuredClone(VISIT)] });
  t.after(() => temp.close());
  const { store } = temp;
  const base = await store.findVersion("visits", { id: VISIT.id });
  const version = { collection: "visits", id: VISIT.id, updatedAt: base.record.updatedAt, revisionSeq: base.revisionSeq };
  await store.upsertVisit({ id: VISIT.id, diagnosis: "Newer" });
  const saved = await store.upsertVisit({ id: VISIT.id, treatmentLog: [{ note: "Gave tablet" }] }, { baseVersion: version });
  assert.equal(saved.diagnosis, "Newer", "appending never overwrites the newer edit");
  assert.equal(saved.treatmentLog.length, 1);
  // A proposal that also overwrites a field is not append-only, so the sequence check applies to it.
  await assert.rejects(store.upsertVisit({ id: VISIT.id, treatmentLog: [{ note: "More" }], diagnosis: "Stale" }, { baseVersion: version }),
    (error) => error.code === "PROPOSAL_CONFLICT");
  assert.equal((await store.listVisits())[0].treatmentLog.length, 1, "the mixed proposal saved nothing");
});
