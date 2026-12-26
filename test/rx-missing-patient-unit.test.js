// #73 UNIT: the Rx agent's `consult` stops with a specific code before any agent-to-agent row or model session when
// the patient is missing (not_found) or has no species (species_missing). A present but unrecognised species keeps
// invalid_species; the catalog and deceased (#74) checks keep their order; a lookup failure stays agent_failed.
// The session factory fails the test if it is ever called. Synthetic data only; no model is called.
import test from "node:test";
import assert from "node:assert/strict";
import { createRxAgent, INVALID_SPECIES, RX_FAILED, RX_PATIENT_NOT_FOUND, SPECIES_MISSING } from "../lib/rxAgent.js";
import { createDrugCatalog } from "../lib/rx/drugCatalog.js";
import { CATALOG_EXPIRED } from "../lib/rx/catalogAge.js";
import { PATIENT_DECEASED } from "../lib/patientStatus.js";

const catalog = createDrugCatalog();
const initiator = { type: "anonymous" };

function agentOver(findPatient, options = {}) {
  const calls = { logged: 0, lookups: 0 };
  const store = {
    findPatient: async (query) => { calls.lookups += 1; return findPatient(query); },
    listVisits: async () => [],
    appendAgentMessage: async () => { calls.logged += 1; return { messageId: "unexpected" }; },
  };
  const agent = createRxAgent({ store, catalog, env: {}, ...options,
    sessionFactory: async () => assert.fail("consult must not open a model session for this patient") });
  return { agent, calls, ask: (patientId = "p-1") => agent.consult({ patientId, visitId: "v-1", question: "Options?", initiator }) };
}

test("#73 unit AC1/AC3: a missing patient returns not_found with no A2A row and no session", async () => {
  for (const missing of [null, undefined]) {
    const { ask, calls } = agentOver(async () => missing);
    const result = await ask("p-none");
    assert.equal(result.ok, false);
    assert.equal(result.code, "not_found");
    assert.equal(result.message, RX_PATIENT_NOT_FOUND);
    assert.ok(result.catalog, "the catalog envelope is still returned");
    assert.deepEqual(calls, { logged: 0, lookups: 1 });
  }
});

test("#73 unit AC1/AC3: a patient with no species returns species_missing with no A2A row and no session", async () => {
  // Decision (plan.md D1): absent, null, empty and whitespace-only species all mean "no species recorded".
  for (const species of [undefined, null, "", "   ", "\t\n"]) {
    const patient = { id: "p-1", name: "Synthetic", ...(species === undefined ? {} : { species }) };
    const { ask, calls } = agentOver(async () => patient);
    const result = await ask();
    assert.equal(result.ok, false, JSON.stringify(species));
    assert.equal(result.code, "species_missing", JSON.stringify(species));
    assert.equal(result.message, SPECIES_MISSING);
    assert.equal(calls.logged, 0);
  }
});

test("#73 unit AC1: a species that is present but unrecognised keeps invalid_species", async () => {
  for (const species of ["dragon", "dog/cat", "Pit bull", 42, ["dog"]]) {
    const { ask, calls } = agentOver(async () => ({ id: "p-1", species }));
    const result = await ask();
    assert.equal(result.code, "invalid_species", JSON.stringify(species));
    assert.equal(result.message, INVALID_SPECIES);
    assert.equal(calls.logged, 0);
  }
});

test("#73 unit AC1: the three messages are distinct, fixed and value-free", () => {
  assert.equal(new Set([RX_PATIENT_NOT_FOUND, SPECIES_MISSING, INVALID_SPECIES]).size, 3);
  assert.match(RX_PATIENT_NOT_FOUND, /patient/i);
  assert.match(SPECIES_MISSING, /species/i);
  assert.doesNotMatch(RX_PATIENT_NOT_FOUND + SPECIES_MISSING, /\$\{|undefined|null/);
});

test("#73 unit AC1: order is kept — deceased before species, catalog before lookup, lookup failure stays agent_failed", async () => {
  // A deceased patient with no species is still refused as deceased (#74 check stays before the species check).
  const dead = agentOver(async () => ({ id: "p-1", isActive: false, deathDate: "2026-12-01T00:00:00.000Z" }));
  const deceased = await dead.ask();
  assert.equal(deceased.code, "patient_deceased");
  assert.equal(deceased.message, PATIENT_DECEASED);
  assert.equal(dead.calls.logged, 0);

  // An expired catalog stops before the patient is looked up at all, even for a missing patient.
  const expired = agentOver(async () => null, { catalogManifest: { catalogVersion: "v", sources: { ecfr: { asOf: "2000-01-01" } } }, now: () => Date.parse("2026-12-26") });
  const blocked = await expired.ask("p-none");
  assert.equal(blocked.code, "catalog_expired");
  assert.equal(blocked.message, CATALOG_EXPIRED);
  assert.equal(expired.calls.lookups, 0);

  // A lookup that throws is a failure of the agent, not a missing patient.
  const broken = agentOver(async () => { throw new Error("storage down"); });
  const failed = await broken.ask();
  assert.equal(failed.code, "agent_failed");
  assert.equal(failed.message, RX_FAILED);
  assert.equal(broken.calls.logged, 0);
});

test("#73 unit (UI): the Ask Rx card shows the server's species and patient messages, not the generic 422/404 text", async () => {
  const { failureMessage, rxMessage } = await import("../public/rx.js");
  const missing = Object.assign(new Error(SPECIES_MISSING), { status: 422, code: "SPECIES_MISSING" });
  assert.equal(failureMessage(missing), SPECIES_MISSING);
  const gone = Object.assign(new Error(RX_PATIENT_NOT_FOUND), { status: 404, code: "PATIENT_NOT_FOUND" });
  assert.equal(failureMessage(gone), RX_PATIENT_NOT_FOUND);
  const unknown = Object.assign(new Error(INVALID_SPECIES), { status: 422, code: "INVALID_SPECIES" });
  assert.equal(failureMessage(unknown), INVALID_SPECIES);
  const unverified = Object.assign(new Error("whatever"), { status: 422 });
  assert.equal(failureMessage(unverified), rxMessage(422), "an ordinary unverifiable 422 keeps its existing text");
});

test("#73 unit: species_missing, not_found and invalid_species are closed audit reasons; neighbouring free text is still refused", async () => {
  const { buildAuditEvent, METADATA_REASONS } = await import("../lib/auditEvents.js");
  const run = { action: "workflow.run_end", outcome: "failure", actor: { type: "system", id: "agent", clinicId: "north", role: "service" },
    target: { type: "workflow_run", id: "run-1" } };
  for (const reason of ["species_missing", "not_found", "invalid_species"]) {
    assert.ok(METADATA_REASONS.includes(reason), reason);
    assert.equal(buildAuditEvent({ ...run, metadata: { source: "ui", reason } }, { boundClinicId: "north" }).metadata.reason, reason);
  }
  for (const reason of ["species missing", "species_missing: dragon", "Species_Missing", "invalid_species: dragon"]) {
    assert.throws(() => buildAuditEvent({ ...run, metadata: { source: "ui", reason } }, { boundClinicId: "north" }), undefined, reason);
  }
});
