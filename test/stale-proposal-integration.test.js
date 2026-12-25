// #34 integration: the real approval gate and the real store, on SQLite and (with VET_PG_TEST_URL) PostgreSQL.
// The issue's reproduction: a newer edit lands between the proposal and its approval; the approval must conflict
// and the newer edit must survive.
import test from "node:test";
import assert from "node:assert/strict";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createVetTools } from "../lib/tools.js";
import { applyOfficeCharge, totalOf } from "../lib/billing.js";
import path from "node:path";
import { createStore } from "../lib/store.js";
import { createTempStore, TEST_CLINIC_LOCATION } from "./helpers/app.js";
import { postgresFactory } from "./storage-contract/postgresFactory.js";

const vetFee = (amount) => [{ item: "Veterinarian", type: "vet-fee", amount }];
const totalFor = (amount) => totalOf(applyOfficeCharge(vetFee(amount)));
const tick = () => new Promise((resolve) => setTimeout(resolve, 5)); // a later edit gets a later updatedAt

const ADAPTERS = {
  SQLite: async (t) => { const temp = await createTempStore(); t.after(() => temp.close()); return temp.store; },
  ...(process.env.VET_PG_TEST_URL ? { PostgreSQL: async (t) => {
    const { authority, directory } = await postgresFactory(t);
    return createStore({ patientsPath: path.join(directory, "patients.json"), visitsPath: path.join(directory, "visits.json"),
      authority, clinicLocation: TEST_CLINIC_LOCATION });
  } } : {}),
};

async function seeded(t, makeStore) {
  const store = await makeStore(t);
  const patient = await store.upsertPatient({ name: "Rex", species: "dog", owner: { name: "Owner" } });
  const visit = await store.upsertVisit({ patientId: patient.id, reasonForVisit: "Ear", costs: vetFee(100),
    assignedVeterinarian: "Dr. Priya Nair" });
  const gate = createApprovalGate({ store, diagnostics: () => {} });
  t.after(() => gate.cancelAll());
  return { store, gate, patient, visit };
}

// Wait until the proposal is listed. Bounded by time, not ticks: since #139 proposals are durable, and a PostgreSQL
// round trip (slower on CI) takes many event-loop ticks.
async function queued(gate, sessionId, { timeoutMs = 10000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [proposal] = await gate.list(sessionId);
    if (proposal) { await gate.whenRecorded(proposal.id); return proposal; }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("proposal was not queued");
}

const justification = "No labeled option for this species; literature supports this use.";
// Extra-label use without a withdrawal time: allowed for a companion animal, refused for a food animal.
const extraLabel = { name: "Drug X", dosage: "1 mg/kg", frequency: "daily", route: "oral", instructions: "With food",
  extraLabel: true, extraLabelJustification: justification, extraLabelDeparture: ["species", "dose"] };
const routine = { name: "Routine medication", dosage: "1 tablet", frequency: "daily", route: "oral", quantity: "5 tablets", instructions: "With food" };

// The conflict audit must carry no field values. Structure-aware: a whole-JSON regex for "200"/"300" also matched
// random digits inside UUIDs (a flaky false failure). Instead every identifier and timestamp must have its exact
// identifier shape (so no value can hide there), the envelope and metadata keys are allowlisted, no key anywhere names
// a cost field, and no other leaf carries a confidential cost amount or the cost item text.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ENVELOPE = ["schemaVersion", "eventId", "timestamp", "clinicId", "actor", "action", "target", "outcome", "requestId", "causationId", "metadata", "sequence"];
const CONFLICT_METADATA = ["collection", "reason", "source"];
const COST_KEYS = /^(costs|totalCost|amount|item|before|after|changes|fields|params)$/;
const CONFIDENTIAL_AMOUNTS = [100, 200, 300, totalFor(100), totalFor(200), totalFor(300)];
const CONFIDENTIAL_TEXT = ["Veterinarian", "vet-fee"];
function assertNoFieldValues(event) {
  assert.deepEqual(Object.keys(event).filter((key) => !ENVELOPE.includes(key)), [], "only the audit envelope");
  assert.match(event.eventId, UUID);
  assert.match(event.causationId, UUID);
  assert.match(event.target.id, UUID);
  assert.equal(event.requestId, `${event.target.id}.conflict`);
  assert.match(event.timestamp, ISO);
  assert.deepEqual(Object.keys(event.target).sort(), ["id", "type"]);
  assert.deepEqual(Object.keys(event.metadata).sort(), CONFLICT_METADATA, "metadata keys are the closed conflict set");
  assert.deepEqual(event.metadata, { collection: "visits", reason: "conflict", source: event.metadata.source });
  // Every remaining leaf (identifier-shaped values excluded above) is free of cost amounts and item text.
  const identifiers = new Set([event.eventId, event.causationId, event.target.id, event.requestId, event.timestamp]);
  const walk = (value, at) => {
    if (Array.isArray(value)) return value.forEach((item, index) => walk(item, `${at}[${index}]`));
    if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        assert.doesNotMatch(key, COST_KEYS, `${at}.${key} is a cost field`);
        walk(child, `${at}.${key}`);
      }
      return;
    }
    if (typeof value === "number" && at !== "event.sequence" && at !== "event.schemaVersion") {
      assert.ok(!CONFIDENTIAL_AMOUNTS.includes(value), `${at} carries a cost amount`);
    }
    if (typeof value === "string" && !identifiers.has(value)) {
      for (const text of CONFIDENTIAL_TEXT) assert.ok(!value.includes(text), `${at} carries cost item text`);
      for (const amount of CONFIDENTIAL_AMOUNTS) assert.ok(!value.includes(String(amount)), `${at} carries a cost amount`);
    }
  };
  walk(event, "event");
}

const benignConflict = () => ({
  schemaVersion: 1, eventId: "6da1221c-2003-433f-a300-3d26a5c1905a", timestamp: "2026-12-25T06:30:10.553Z", clinicId: null,
  actor: { type: "system", id: "agent", clinicId: null, role: "service" }, action: "approval.conflict",
  target: { type: "approval_action", id: "a066af47-e016-44d9-9b73-54b94620a8ec" }, outcome: "denied",
  requestId: "a066af47-e016-44d9-9b73-54b94620a8ec.conflict", causationId: "4191de33-9713-45e3-8177-649843258c0c",
  metadata: { collection: "visits", reason: "conflict", source: "chat" }, sequence: 6,
});

test("unit: the redaction check ignores benign digits in identifiers and still refuses leaked cost values and item text", () => {
  assertNoFieldValues(benignConflict());
  const leaks = [
    (e) => { e.metadata.amount = 300; },
    (e) => { e.metadata.note = "Veterinarian fee"; },
    (e) => { e.costs = [{ item: "Veterinarian", amount: 200 }]; },
    (e) => { e.requestId = "total-300"; },
    (e) => { e.target.id = "Veterinarian"; },
    (e) => { e.metadata.fields = ["costs"]; e.metadata.after = 200; },
  ];
  for (const leak of leaks) {
    const event = benignConflict();
    leak(event);
    assert.throws(() => assertNoFieldValues(event), assert.AssertionError, JSON.stringify(event));
  }
});

const visitOf = async (store, id) => (await store.listVisits()).find((visit) => visit.id === id);

for (const [adapter, makeStore] of Object.entries(ADAPTERS)) {
  test(`integration (${adapter}): issue #34 reproduction, a concurrent edit then approve conflicts and the newer edit survives`, async (t) => {
    const { store, gate, visit } = await seeded(t, makeStore);
    assert.equal(visit.totalCost, totalFor(100));
    const outcome = gate.propose("s1", "upsert_visit", { id: visit.id, costs: vetFee(200) }, "chat");
    const proposal = await queued(gate, "s1");
    const total = proposal.changes.find((change) => change.field === "totalCost");
    assert.deepEqual([total.before, total.after], [totalFor(100), totalFor(200)], "the card was based on the $100 record");

    await tick();
    const concurrent = await store.upsertVisit({ id: visit.id, costs: vetFee(300) }, { source: "ui", sessionId: "other-session" });
    assert.equal(concurrent.totalCost, totalFor(300));

    await assert.rejects(gate.approve("s1", proposal.id, undefined, { requestId: "decision-1" }), (error) => error.code === "PROPOSAL_CONFLICT");
    const result = await outcome;
    assert.equal(result.approved, false);
    assert.equal(result.code, "conflict");
    const saved = await visitOf(store, visit.id);
    assert.equal(saved.totalCost, totalFor(300), "the newer $300 edit survives");
    assert.deepEqual(saved.costs, concurrent.costs);

    const events = await store.listAuditEvents();
    assert.equal(events.filter((event) => event.action === "visit.update").length, 1, "only the concurrent edit was saved");
    const conflict = events.filter((event) => event.action === "approval.conflict");
    assert.equal(conflict.length, 1);
    assert.equal(conflict[0].target.id, proposal.id);
    assert.equal(conflict[0].outcome, "denied");
    assertNoFieldValues(conflict[0]);
    const terminal = events.find((event) => event.action === "workflow.proposal_terminal" && event.target?.id === proposal.id);
    assert.equal(terminal.metadata.terminal, "failed");
    assert.equal(terminal.metadata.reason, "conflict");
  });

  test(`integration (${adapter}): approving with no edit in between saves as before`, async (t) => {
    const { store, gate, visit } = await seeded(t, makeStore);
    const outcome = gate.propose("s1", "upsert_visit", { id: visit.id, costs: vetFee(200) }, "chat");
    const proposal = await queued(gate, "s1");
    await tick();
    assert.equal(await gate.approve("s1", proposal.id), true);
    const result = await outcome;
    assert.equal(result.approved, true);
    assert.equal((await visitOf(store, visit.id)).totalCost, totalFor(200));
    assert.equal((await store.listAuditEvents()).some((event) => event.action === "approval.conflict"), false);
  });

  test(`integration (${adapter}): a new-record proposal still saves, even after other records change`, async (t) => {
    const { store, gate, patient, visit } = await seeded(t, makeStore);
    const outcome = gate.propose("s1", "upsert_visit", { patientId: patient.id, reasonForVisit: "Follow-up" }, "chat");
    const proposal = await queued(gate, "s1");
    await tick();
    await store.upsertVisit({ id: visit.id, diagnosis: "Otitis" });
    assert.equal(await gate.approve("s1", proposal.id), true);
    const result = await outcome;
    assert.equal(result.approved, true);
    assert.equal((await visitOf(store, result.record.id)).reasonForVisit, "Follow-up");
  });

  test(`integration (${adapter}): a stale patient proposal conflicts and keeps the newer patient edit`, async (t) => {
    const { store, gate, patient } = await seeded(t, makeStore);
    const outcome = gate.propose("s1", "upsert_patient", { id: patient.id, owner: { phone: "555-0100" } }, "chat");
    const proposal = await queued(gate, "s1");
    await tick();
    await store.upsertPatient({ id: patient.id, owner: { phone: "555-0199" } });
    await assert.rejects(gate.approve("s1", proposal.id), (error) => error.code === "PROPOSAL_CONFLICT");
    assert.equal((await outcome).code, "conflict");
    assert.equal((await store.findPatient({ id: patient.id })).owner.phone, "555-0199");
  });

  test(`integration (${adapter}): the agent's upsert tool reports the conflict through the real gate`, async (t) => {
    const { store, gate, visit } = await seeded(t, makeStore);
    const tools = createVetTools(store, (tool, params, trace) => gate.propose("s1", tool, params, "chat", undefined, trace), "chat");
    const upsert = tools.find((tool) => tool.name === "upsert_visit");
    const reply = upsert.execute("call-1", { id: visit.id, diagnosis: "Proposed diagnosis" });
    const proposal = await queued(gate, "s1");
    await tick();
    await store.upsertVisit({ id: visit.id, diagnosis: "Newer diagnosis" });
    await assert.rejects(gate.approve("s1", proposal.id), (error) => error.code === "PROPOSAL_CONFLICT");
    const text = (await reply).content[0].text;
    assert.match(text, /changed since (this|the) proposal/i);
    assert.match(text, /Nothing was saved/);
    assert.equal((await visitOf(store, visit.id)).diagnosis, "Newer diagnosis");
  });
}

for (const [adapter, makeStore] of Object.entries(ADAPTERS)) {
  // Approved rule: a visit proposal whose every field (other than id) is append-only (medications, treatmentLog)
  // skips the version comparison, because appending cannot overwrite a newer edit. Everything else keeps the check.
  test(`integration (${adapter}): an append-only medication proposal still saves after an unrelated newer edit, keeping it`, async (t) => {
    const { store, gate, visit } = await seeded(t, makeStore);
    const outcome = gate.propose("s1", "upsert_visit", { id: visit.id, medications: [routine], treatmentLog: [{ note: "Gave tablet" }] }, "chat");
    const proposal = await queued(gate, "s1");
    await tick();
    await store.upsertVisit({ id: visit.id, diagnosis: "Newer diagnosis" });
    assert.equal(await gate.approve("s1", proposal.id), true);
    assert.equal((await outcome).approved, true);
    const saved = await visitOf(store, visit.id);
    assert.equal(saved.diagnosis, "Newer diagnosis", "the newer edit survives");
    assert.equal(saved.medications.length, 1);
    assert.equal((await store.listAuditEvents()).some((event) => event.action === "approval.conflict"), false);
  });

  test(`integration (${adapter}): a mixed proposal (medications plus costs) still conflicts`, async (t) => {
    const { store, gate, visit } = await seeded(t, makeStore);
    const outcome = gate.propose("s1", "upsert_visit", { id: visit.id, medications: [routine], costs: vetFee(200) }, "chat");
    const proposal = await queued(gate, "s1");
    await tick();
    await store.upsertVisit({ id: visit.id, costs: vetFee(300) });
    await assert.rejects(gate.approve("s1", proposal.id), (error) => error.code === "PROPOSAL_CONFLICT");
    assert.equal((await outcome).code, "conflict");
    const saved = await visitOf(store, visit.id);
    assert.equal(saved.totalCost, totalFor(300));
    assert.equal((saved.medications ?? []).length, 0, "no part of the mixed proposal was saved");
  });

  test(`integration (${adapter}): an append-only proposal is still refused when the visit moved to a food animal after the proposal`, async (t) => {
    const { store, gate, visit } = await seeded(t, makeStore);
    const cow = await store.upsertPatient({ name: "Daisy", species: "cattle", owner: { name: "Farmer" } });
    const outcome = gate.propose("s1", "upsert_visit", { id: visit.id, medications: [extraLabel] }, "chat");
    const proposal = await queued(gate, "s1");
    await tick();
    await store.upsertVisit({ id: visit.id, patientId: cow.id });
    await assert.rejects(gate.approve("s1", proposal.id), (error) => error.code === "PRESCRIPTION_RECORD_INCOMPLETE" && /withdrawalTime/.test(error.message));
    assert.equal((await outcome).approved, false);
    const saved = await visitOf(store, visit.id);
    assert.equal(saved.patientId, cow.id);
    assert.equal((saved.medications ?? []).length, 0, "the re-check against the current record refused the entry");
  });
}

if (!process.env.VET_PG_TEST_URL) {
  test("integration (PostgreSQL) skipped: set VET_PG_TEST_URL to run the stale proposal checks on PostgreSQL 16", { skip: true }, () => {});
}
