// #74 UNIT: Ask Rx refuses a patient recorded as deceased. The rule (lib/patientStatus.js), the Rx agent's own
// patient check (defence in depth for any caller), the audit vocabularies that keep the refusal's reason, and the
// UI's button condition and 409 text. Synthetic data only; no model is called.
import test from "node:test";
import assert from "node:assert/strict";
import { isDeceased, PATIENT_DECEASED, PATIENT_DECEASED_CODE } from "../lib/patientStatus.js";
import { createRxAgent } from "../lib/rxAgent.js";
import { createDrugCatalog } from "../lib/rx/drugCatalog.js";
import { buildAuditInput } from "../lib/httpAudit.js";
import { buildAuditEvent, METADATA_REASONS } from "../lib/auditEvents.js";
import { isPublicError } from "../lib/publicError.js";

test("#74 unit: only isActive false is deceased; the message is fixed and value-free", () => {
  assert.equal(PATIENT_DECEASED, "This patient is recorded as deceased");
  assert.equal(PATIENT_DECEASED_CODE, "PATIENT_DECEASED");
  for (const [patient, expected] of [
    [{ isActive: false, deathDate: "2026-12-01T00:00:00.000Z" }, true], [{ isActive: false }, true],
    [{ isActive: true, deathDate: null }, false], [{}, false], [{ isActive: undefined }, false], [null, false], [undefined, false],
  ]) assert.equal(isDeceased(patient), expected, JSON.stringify(patient));
});

function rxAgentOver(patient) {
  const calls = { logged: 0, sessions: 0, prompts: 0 };
  const store = {
    findPatient: async () => patient,
    listVisits: async () => [],
    appendAgentMessage: async () => { calls.logged += 1; return { id: "row" }; },
  };
  const agent = createRxAgent({ store, catalog: createDrugCatalog(), env: {}, sessionFactory: async () => {
    calls.sessions += 1;
    return { subscribe: () => () => {}, async prompt() { calls.prompts += 1; }, dispose() {} };
  } });
  return { agent, calls };
}

test("#74 unit: the Rx agent refuses an inactive patient before any A2A row or model session", async () => {
  const { agent, calls } = rxAgentOver({ id: "p-dead", name: "Synthetic", species: "dog", isActive: false, deathDate: "2026-12-01T00:00:00.000Z" });
  const result = await agent.consult({ patientId: "p-dead", visitId: "v-1", question: "Options?", initiator: { type: "anonymous" } });
  assert.equal(result.ok, false);
  assert.equal(result.code, "patient_deceased");
  assert.equal(result.message, PATIENT_DECEASED);
  assert.deepEqual(calls, { logged: 0, sessions: 0, prompts: 0 });
});

test("#74 unit: a revived patient (isActive true again) reaches the Rx session", async () => {
  const { agent, calls } = rxAgentOver({ id: "p-back", name: "Synthetic", species: "dog", isActive: true, deathDate: null });
  const result = await agent.consult({ patientId: "p-back", visitId: "v-1", question: "Options?", initiator: { type: "anonymous" } });
  assert.notEqual(result.code, "patient_deceased");
  assert.equal(calls.sessions, 1);
  assert.ok(calls.logged >= 1, "the request was logged before the session ran");
});

test("#74 unit: both closed audit vocabularies keep reason patient_deceased", () => {
  assert.ok(METADATA_REASONS.includes("patient_deceased"));
  const actor = { type: "staff", id: "vet-1", clinicId: "north", role: "veterinarian" };
  const input = buildAuditInput({ action: "rx_consultation", outcome: "denied", actor, target: { type: "visit", id: "v-1" },
    metadata: { source: "ui", reason: "patient_deceased", status: 409 } });
  assert.deepEqual(input.metadata, { source: "ui", reason: "patient_deceased", status: 409 });
  const event = buildAuditEvent(input, { boundClinicId: "north" });
  assert.equal(event.metadata.reason, "patient_deceased");
  // Neighbouring unknown reasons are still dropped or refused.
  assert.equal(buildAuditInput({ action: "rx_consultation", outcome: "denied", actor, metadata: { reason: "patient_dead" } }).metadata, undefined);
  assert.throws(() => buildAuditEvent({ ...input, metadata: { reason: "patient_dead" } }, { boundClinicId: "north" }));
});

test("#74 unit: the store's refusal is a public, value-free prescription error", async () => {
  const { deceasedPrescriptionError } = await import("../lib/patientStatus.js");
  const error = deceasedPrescriptionError();
  assert.equal(error.message, PATIENT_DECEASED);
  assert.equal(error.code, "PRESCRIPTION_RECORD_INCOMPLETE");
  assert.ok(isPublicError(error));
});

test("#74 unit (UI): no Ask Rx for an inactive patient, and the 409 refusal text is shown as sent", async () => {
  const { patientCanAskRx, failureMessage, rxMessage } = await import("../public/rx.js");
  assert.equal(patientCanAskRx({ id: "p", isActive: false }), false);
  assert.equal(patientCanAskRx({ id: "p", isActive: true }), true);
  assert.equal(patientCanAskRx({ id: "p" }), true, "older list rows without the field keep the button");
  assert.equal(patientCanAskRx(null), false);
  const stale = Object.assign(new Error(PATIENT_DECEASED), { status: 409, code: PATIENT_DECEASED_CODE });
  assert.equal(failureMessage(stale), PATIENT_DECEASED);
  const off = Object.assign(new Error("Prescription recommendations are switched off"), { status: 409 });
  assert.equal(failureMessage(off), rxMessage(409), "the switched-off 409 keeps its existing text");
});
