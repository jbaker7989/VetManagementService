// #239: the dose calculator refuses a recorded weight outside the plausible range for the patient's species.
// Synthetic patients, the bundled label catalog and replayed (recorded) model answers only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { calculateDose } from "../lib/rx/dose.js";
import { WEIGHT_RANGES_KG, weightRangeFor } from "../lib/rx/weightRanges.js";
import { attachDoses } from "../lib/rx/uiContracts.js";
import { createDrugCatalog } from "../lib/rx/drugCatalog.js";
import { createRxAgent } from "../lib/rxAgent.js";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createTempStore } from "./helpers/app.js";
import { serve, signIn, call, clinicEnv } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { renderRxCardText } from "./helpers/rx-card-text.js";

const catalog = createDrugCatalog();
const replay = async (id) => JSON.parse(await readFile(new URL(`../eval/rx/recordings/${id}.json`, import.meta.url), "utf8")).response;
const now = new Date("2026-12-20T12:00:00Z");
const dose = (patient, quote = "1 mg/kg") => calculateDose({ section: { text: quote }, labelAmountQuote: quote, patient: { weightRecordedAt: now.toISOString(), ...patient }, now });
const CHECK_WEIGHT = "Check the recorded weight";

// The owner-approved draft (2026-12-26), pending the medical director's review (MA-33, #164).
const DRAFT = {
  dog: [0.1, 120], cat: [0.05, 20], horse: [10, 1500], cattle: [10, 1600], swine: [0.5, 500], sheep: [1, 200],
  goat: [1, 180], chicken: [0.02, 8], turkey: [0.03, 30], fish: [0.001, 50], ferret: [0.1, 3.5], rabbit: [0.03, 12], bird: [0.005, 15],
};

// --- Unit ---------------------------------------------------------------------------------------------------
test("#239 AC1 unit: the rule list holds exactly the approved per-species ranges, frozen, with its source and review status", () => {
  assert.deepEqual(Object.fromEntries(Object.entries(WEIGHT_RANGES_KG.species).map(([k, v]) => [k, [v.minKg, v.maxKg]])), DRAFT);
  assert.ok(Object.isFrozen(WEIGHT_RANGES_KG) && Object.isFrozen(WEIGHT_RANGES_KG.species) && Object.values(WEIGHT_RANGES_KG.species).every(Object.isFrozen));
  assert.match(WEIGHT_RANGES_KG.source, /owner/i);
  assert.match(WEIGHT_RANGES_KG.status, /medical director/i);
});

for (const [species, [min, max]] of Object.entries(DRAFT)) {
  test(`#239 AC2/AC3 unit: ${species} calculates at ${min} and ${max} kg and refuses just outside`, () => {
    for (const weightKg of [min, max]) assert.equal(dose({ species, weightKg }).kind, "calculated", `${species} ${weightKg} kg`);
    for (const weightKg of [min * 0.999, max * 1.001]) assert.deepEqual(dose({ species, weightKg }), { kind: "unparseable", reason: "weight-implausible" }, `${species} ${weightKg} kg`);
  });
}

test("#239 AC2 unit: the issue's examples are refused, and synonyms or casing resolve to the species", () => {
  assert.deepEqual(dose({ species: "dog", weightKg: 0.0000001 }), { kind: "unparseable", reason: "weight-implausible" });
  assert.deepEqual(dose({ species: "dog", weightKg: 1e15 }), { kind: "unparseable", reason: "weight-implausible" });
  assert.equal(dose({ species: "Canine", weightKg: 30 }).kind, "calculated");
  assert.equal(dose({ species: " Kitten ", weightKg: 1 }).kind, "calculated");
  assert.deepEqual(dose({ species: "Feline", weightKg: 30 }), { kind: "unparseable", reason: "weight-implausible" });
});

test("#239 unit: with no recognised species there is no range, so no dose is calculated (fail closed)", () => {
  for (const species of [undefined, null, "", "   ", "dragon", "dog and cat", 7]) {
    assert.deepEqual(dose({ species, weightKg: 30 }), { kind: "unparseable", reason: "weight-range-unknown" }, String(species));
    assert.equal(weightRangeFor(species), null);
  }
  assert.deepEqual(weightRangeFor("dog"), { species: "dog", minKg: 0.1, maxKg: 120 });
});

test("#239 AC3 unit: inside the range, minMg, maxMg and the formula are exactly as before", () => {
  const result = dose({ species: "dog", weightKg: 30 }, "2 mg/lb once daily");
  assert.equal(result.kind, "calculated");
  assert.equal(result.phases[0].minMg, 132.3);
  assert.equal(result.phases[0].maxMg, 132.3);
  assert.equal(result.phases[0].formula, "30 kg × 2.20462 = 66.14 lb; 2 mg/lb × 66.14 lb = 132.3 mg once daily");
});

test("#239 unit: an invalid weight keeps its existing reason, before the range check", () => {
  for (const weightKg of [0, -1, NaN, Infinity, "30"]) assert.equal(dose({ species: "dog", weightKg }).reason, "weight-missing-or-invalid");
});

test("#239 AC2 unit: the card tells the vet to check the recorded weight and shows no calculated dose", async () => {
  const option = { name: "Carprofen", cfr: "21 CFR 520.304", route: "oral", rxOnly: true, labelAmountQuote: "1 mg/kg",
    dose: { kind: "unparseable", reason: "weight-implausible" }, tabletSuggestions: [] };
  const card = await renderRxCardText({ options: [option] });
  assert.match(card.text, new RegExp(CHECK_WEIGHT));
  assert.equal(card.doseLines.length, 1);
  assert.doesNotMatch(card.doseLines[0], /\d+(\.\d+)? mg\b/);
});

// --- Integration --------------------------------------------------------------------------------------------
test("#239 AC2 integration: through the Ask Rx pipeline, an implausible dog weight is refused on every option", async (t) => {
  const dog = { id: "p-239", name: "Synthetic Typo Dog", species: "dog", breed: "mixed", weightKg: 300,
    weightRecordedAt: new Date(Date.now() - 86_400_000).toISOString(), owner: { name: "Synthetic Owner" } };
  const temp = await createTempStore({ patients: [dog], visits: [{ id: "v-239", patientId: dog.id, status: "in-treatment", medications: [] }] });
  t.after(() => temp.close());
  const agent = createRxAgent({ store: temp.store, catalog, executor: EXEC, sessionFactory: replaySession(await replay("dog-osteoarthritis")), env: {} });
  const result = await agent.consult({ patientId: dog.id, visitId: "v-239", question: "Osteoarthritis options?", initiator: VET });
  assert.equal(result.ok, true, JSON.stringify(result));
  const stored = await temp.store.findPatient({ id: dog.id });
  const attached = attachDoses(result.recommendation, { catalog, patient: stored });
  assert.ok(attached.options.length > 0);
  for (const option of attached.options) {
    assert.deepEqual(option.dose, { kind: "unparseable", reason: "weight-implausible" });
    assert.deepEqual(option.tabletSuggestions, []);
  }
});

// --- End-to-end ---------------------------------------------------------------------------------------------
test("#239 AC2 end-to-end: a veterinarian's HTTP Ask Rx consultation returns the refusal and the card says to check the weight", async (t) => {
  const dog = { id: "p-239e", name: "Synthetic E2E Typo Dog", species: "Dog", breed: "mixed", weightKg: 0.0000001,
    weightRecordedAt: new Date().toISOString(), owner: { name: "Synthetic Owner" } };
  const visit = { id: "v-239e", patientId: dog.id, assignedVeterinarian: "Dr. Synthetic Vet", medications: [], status: "checked-in" };
  const temp = await createTempStore({ patients: [dog], visits: [visit] });
  const provider = await startOidcProvider({ subject: "oidc|vet-239" });
  const approvals = createApprovalGate({ store: temp.store, timeoutMs: 60000 });
  const roster = [{ id: "vet-239", name: visit.assignedVeterinarian, staffId: "vet-239" }];
  const rxAgent = createRxAgent({ store: temp.store, catalog, executor: EXEC, sessionFactory: replaySession(await replay("dog-osteoarthritis")), env: {} });
  const running = await serve(createApp({ dataStore: temp.store, approvals, rxAgent, rxEnablement: { status: async () => ({ enabled: true }) },
    veterinarians: { list: async () => roster, listSync: () => roster },
    env: clinicEnv({ issuer: provider.issuer, members: [{ sub: "oidc|vet-239", id: "vet-239", role: "veterinarian" }] }), allowLoopbackOIDCForTests: true }));
  const headers = { ...await signIn(running.base, provider), "Content-Type": "application/json" };
  const sessionId = JSON.parse((await call(running.base, "/api/session", { method: "POST", headers, body: {} })).body).sessionId;
  t.after(async () => { await approvals.cancelSession(sessionId); await running.close(); await provider.close(); await temp.close(); });

  const response = await call(running.base, `/api/visits/${visit.id}/rx-consultations`, { method: "POST", headers, body: { sessionId, question: "Osteoarthritis options?" } });
  assert.equal(response.status, 200, response.body);
  const { recommendation } = JSON.parse(response.body);
  assert.ok(recommendation.options.length > 0);
  for (const option of recommendation.options) assert.deepEqual(option.dose, { kind: "unparseable", reason: "weight-implausible" });
  const card = await renderRxCardText(recommendation);
  assert.match(card.text, new RegExp(CHECK_WEIGHT));
  assert.ok(card.doseLines.every((line) => !/= \d/.test(line)), "no calculated dose is shown");
});

const VET = { type: "staff", id: "vet-1", clinicId: null, role: "veterinarian" };
const EXEC = { type: "system", id: "agent", clinicId: null, role: "service" };
function replaySession(answer) {
  return async () => {
    let listen = () => {};
    return {
      subscribe(fn) { listen = fn; return () => { listen = () => {}; }; },
      async prompt() {
        listen({ type: "message_start", message: { role: "assistant" } });
        listen({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: JSON.stringify(answer) } });
      },
      async abort() {}, dispose() {},
    };
  };
}
