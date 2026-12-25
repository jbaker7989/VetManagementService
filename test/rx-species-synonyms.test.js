import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.js";
import { createRxAgent, RX_UNVERIFIABLE } from "../lib/rxAgent.js";
import { createDrugCatalog } from "../lib/rx/drugCatalog.js";
import { validateRecommendation } from "../lib/rx/recommendation.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createTempStore, browserFetch, issueSession } from "./helpers/app.js";
import { unwrapDataBlock } from "./helpers/dataBlock.js";
import { serve } from "./helpers/audit-history.js";

const refusal = "species not recognized; update the patient's species";
const section = { cfr: "21 CFR 520.304", name: "Carprofen", route: "oral", prescriptionOnly: true, species: ["dog"],
  text: "Conditions of use in dogs—(1) Amount. 2 mg per pound (/lb) of body weight once daily.\n(2) Indications. Relief of pain.\n(3) Limitations. Use with care." };
const catalog = createDrugCatalog({ catalog: { asOf: "2026-12-17", drugs: [section] } });
const response = () => ({ catalogAsOf: catalog.asOf, species: "dog", noApprovedOption: false, noApprovedOptionReason: null,
  options: [{ cfr: section.cfr, name: section.name, route: section.route, rxOnly: true, species: ["dog"],
    labelAmountQuote: "2 mg per pound (/lb) of body weight once daily.", indicationsQuote: "Relief of pain.", cautions: [] }],
  questions: [], rejectedCount: 0 });
const patient = { id: "p-synonym", name: "Synthetic patient", species: "canine", owner: { name: "Synthetic owner" } };
const visit = { id: "v-synonym", patientId: patient.id, status: "checked-in", assignedVeterinarian: "Dr. Priya Nair", medications: [] };
const initiator = { type: "anonymous", id: null, clinicId: null, role: null };
const dogNames = ["dog", "Dog", "canine", "Dogs", "puppy", "Labrador retriever dog"];
function fakeModel(answer = response()) {
  const prompts = [];
  const patientReads = [];
  let sessions = 0;
  return { prompts, patientReads, get sessions() { return sessions; }, factory: async ({ customTools }) => {
    sessions++;
    const tool = customTools.find(tool => tool.name === "find_patient");
    patientReads.push(await tool.execute("read-patient", { id: patient.id }));
    let listener;
    return { subscribe(fn) { listener = fn; return () => {}; }, async prompt(prompt) {
      prompts.push(prompt);
      listener({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: JSON.stringify(answer) } });
    }, dispose() {} };
  } };
}
async function fixture(t, species = "canine", answer = response(), registerCleanup = true) {
  const temp = await createTempStore({ patients: [{ ...patient, species }], visits: [visit] });
  const model = fakeModel(answer);
  const rx = createRxAgent({ store: temp.store, catalog, sessionFactory: model.factory });
  if (registerCleanup) t.after(() => temp.close());
  return { ...temp, model, rx };
}
async function httpFixture(t, species, answer) {
  const f = await fixture(t, species, answer, false);
  const approvals = createApprovalGate({ store: f.store, timeoutMs: 1000 });
  const running = await serve(createApp({ dataStore: f.store, rxAgent: f.rx, rxCatalog: catalog,
    rxEnablement: { status: async () => ({ enabled: true }) }, approvals, env: {} }));
  const fetch = browserFetch(running.base);
  const sessionId = await issueSession({ fetch });
  t.after(async () => { await approvals.cancelSession(sessionId); await running.close(); await f.close(); });
  const post = (route, body) => fetch(route, { method: "POST",
    headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify({ sessionId, ...body }) });
  return { ...f, post, approvals, sessionId };
}

test("#72 unit regression: canine patient keeps the approved dog option", () => {
  const result = validateRecommendation(response(), { catalog, species: "canine" });
  assert.deepEqual(result.errors, []);
  assert.equal(result.recommendation.options.length, 1);
  assert.equal(result.recommendation.species, "dog");
});

test("#72 unit: canonical species reuses vocabulary, synonyms, plurals and breed-plus-species", async () => {
  const { canonicalSpecies } = await import("../lib/rx/species.js");
  for (const [input, species] of [
    ...dogNames.map(input => [input, "dog"]), ["Canine", "dog"], ["puppies", "dog"], ["canines", "dog"],
    ["kitten", "cat"], ["feline", "cat"], ["cats", "cat"], ["kittens", "cat"], ["felines", "cat"],
    ["Bovine", "cattle"], ["equine", "horse"], ["cows", "cattle"], ["horses", "horse"],
    ["pigs", "swine"], ["lambs", "sheep"], ["goats", "goat"], ["chickens", "chicken"],
    ["turkeys", "turkey"], ["trout", "fish"], ["ferrets", "ferret"], ["rabbits", "rabbit"], ["birds", "bird"],
    ["  DOG  ", "dog"], ["canine dog puppy", "dog"],
  ]) assert.deepEqual(canonicalSpecies(input), { species, reason: null }, input);
  for (const input of ["dragon", "dogfish", "Labrador retriever", "", "  ", null, undefined, 4, {}]) {
    assert.deepEqual(canonicalSpecies(input), { species: null, reason: "unrecognized" }, String(input));
  }
  for (const input of ["dog/cat", "canine feline", "dog and equine", "Bovine/cat"]) {
    assert.deepEqual(canonicalSpecies(input), { species: null, reason: "ambiguous" }, input);
  }
});

test("#72 unit: validation compares canonical response and option forms and rejects ambiguous forms", () => {
  for (const species of dogNames) {
    const raw = response();
    raw.species = species;
    raw.options[0].species = [species];
    const result = validateRecommendation(raw, { catalog, species: "puppy" });
    assert.deepEqual(result.errors, [], species);
    assert.equal(result.recommendation.options.length, 1, species);
    assert.deepEqual(result.recommendation.options[0].species, ["dog"]);
  }
  for (const species of ["dog/cat", "dragon", "cat"]) {
    assert.equal(validateRecommendation({ ...response(), species }, { catalog, species: "dog" }).recommendation, null);
    assert.equal(validateRecommendation(response(), { catalog, species }).recommendation, null);
    const raw = response();
    raw.options[0].species = [species];
    assert.equal(validateRecommendation(raw, { catalog, species: "dog" }).recommendation.options.length, 0);
  }
});

test("#72 integration: canonical request precedes fake model and verified validation without rewriting patient", async (t) => {
  for (const species of dogNames) {
    const f = await fixture(t, species);
    const result = await f.rx.consult({ patientId: patient.id, visitId: visit.id, question: "Options?", initiator });
    assert.equal(result.ok, true, species);
    assert.equal(result.recommendation.options.length, 1, species);
    assert.match(f.model.prompts[0], /Patient species: dog\n/);
    assert.equal(f.model.prompts.length, 1);
    const rows = await f.store.listAgentMessages();
    assert.deepEqual(rows.map(row => row.kind), ["request", "response", "validation"]);
    assert.equal(rows[0].content, f.model.prompts[0]);
    assert.equal((await f.store.findPatient({ id: patient.id })).species, species);
  }
});

test("#72 integration: model patient tool receives canonical species", async (t) => {
  const f = await fixture(t, "canine");
  await f.rx.consult({ patientId: patient.id, question: "Options?", initiator });
  const read = JSON.parse(unwrapDataBlock(f.model.patientReads[0].content[0].text));
  assert.equal(read.species, "dog");
});

test("#72 integration: unknown and ambiguous species are refused before session creation or agent logging", async (t) => {
  for (const species of ["dragon", "dog/cat"]) {
    const f = await fixture(t, species);
    const result = await f.rx.consult({ patientId: patient.id, question: "Options?", initiator });
    assert.equal(result.ok, false);
    assert.equal(result.code, "invalid_species");
    assert.equal(result.message, refusal);
    assert.equal(f.model.sessions, 0);
    assert.equal(f.model.prompts.length, 0);
    assert.deepEqual(await f.store.listAgentMessages(), []);
  }
});

test("#72 end-to-end: canine patient receives a verified option through HTTP Ask Rx", async (t) => {
  const f = await httpFixture(t, "canine");
  const result = await f.post(`/api/visits/${visit.id}/rx-consultations`, { question: "Options?" });
  assert.equal(result.status, 200);
  const body = await result.json();
  assert.equal(body.recommendation.species, "dog");
  assert.equal(body.recommendation.options.length, 1);
  assert.equal(body.recommendation.options[0].cfr, section.cfr);
  assert.match(body.answer, /Carprofen/);
  assert.equal((await f.store.verifyAgentMessages()).ok, true);
});

test("#72 end-to-end: invalid species 422 is distinct from ordinary unverifiable 422", async (t) => {
  for (const species of ["dragon", "dog/cat"]) {
    const f = await httpFixture(t, species);
    const result = await f.post(`/api/visits/${visit.id}/rx-consultations`, { question: "Options?" });
    assert.equal(result.status, 422);
    assert.equal((await result.json()).error, refusal);
    assert.equal(f.model.sessions, 0);
    assert.equal((await f.store.listAgentMessages()).length, 0);
  }
  const f = await httpFixture(t, "dog", {});
  const result = await f.post(`/api/visits/${visit.id}/rx-consultations`, { question: "Options?" });
  assert.equal(result.status, 422);
  assert.equal((await result.json()).error, RX_UNVERIFIABLE);
  assert.equal(f.model.prompts.length, 2);
});

test("#72 integration: proposal species gate accepts synonyms and refuses unknown, ambiguous or wrong species", async (t) => {
  const medication = { name: section.name, fdaReference: section.cfr, route: section.route,
    dosage: "44 mg", frequency: "Once daily", quantity: "10 tablets", instructions: "Give with food" };
  for (const species of ["canine", "Dogs", "Labrador retriever dog", "dragon", "dog/cat", "cat"]) {
    const f = await httpFixture(t, species);
    const result = await f.post(`/api/visits/${visit.id}/rx-proposals`, { kind: "medication", medication });
    const expected = dogNames.includes(species) ? 202 : 400;
    assert.equal(result.status, expected, `${species}: ${await result.text()}`);
    assert.equal((await f.approvals.list(f.sessionId)).length, expected === 202 ? 1 : 0);
    assert.deepEqual((await f.store.listVisits())[0].medications, []);
  }
});

const weakSpeciesTerms = [
  ["cattle", ["bull", "bulls", "steer", "steers", "heifer", "heifers", "calf", "calves"]],
  ["goat", ["kid", "kids"]],
  ["chicken", ["layer", "layers", "pullet", "pullets", "broiler", "broilers"]],
  ["swine", ["boar", "boars", "sow", "sows", "gilt", "gilts"]],
  ["turkey", ["poult", "poults"]],
  ["horse", ["mare", "mares", "stallion", "stallions", "foal", "foals"]],
  ["sheep", ["lamb", "lambs", "ewe", "ewes"]],
];

test("#72 review unit: weak livestock terms cannot identify a breed as another species", async () => {
  const { canonicalSpecies } = await import("../lib/rx/species.js");
  for (const [input, species] of [["Pit bull", null], ["Bull Terrier", null], ["Bull Terrier dog", "dog"],
    ["bull", "cattle"], ["Kids", "goat"], ["Labrador retriever dog", "dog"], ["Mare", "horse"]]) {
    assert.deepEqual(canonicalSpecies(input), { species, reason: species ? null : "unrecognized" }, input);
  }
  for (const [species, terms] of weakSpeciesTerms) {
    for (const term of terms) {
      assert.deepEqual(canonicalSpecies(`  ${term.toUpperCase()}  `), { species, reason: null }, term);
      assert.deepEqual(canonicalSpecies(`Synthetic ${term}`), { species: null, reason: "unrecognized" }, term);
      assert.deepEqual(canonicalSpecies(`${term} dog`), { species: "dog", reason: null }, term);
      assert.deepEqual(canonicalSpecies(`${term}.`), { species: null, reason: "unrecognized" }, term);
    }
  }
});

test("#72 review integration: bare bull breeds are refused before model creation and agent logging", async (t) => {
  for (const species of ["Pit bull", "Bull Terrier"]) {
    const f = await fixture(t, species);
    const result = await f.rx.consult({ patientId: patient.id, question: "Options?", initiator });
    assert.equal(result.code, "invalid_species", species);
    assert.equal(result.message, refusal);
    assert.equal(f.model.sessions, 0);
    assert.deepEqual(await f.store.listAgentMessages(), []);
  }
});

test("#72 review end-to-end: bull breed requires an explicit dog species for HTTP Ask Rx", async (t) => {
  for (const species of ["Pit bull", "Bull Terrier", "Bull Terrier dog"]) {
    const f = await httpFixture(t, species);
    const result = await f.post(`/api/visits/${visit.id}/rx-consultations`, { question: "Options?" });
    const body = await result.json();
    if (species === "Bull Terrier dog") {
      assert.equal(result.status, 200);
      assert.equal(body.recommendation.species, "dog");
      assert.equal(body.recommendation.options.length, 1);
    } else {
      assert.equal(result.status, 422);
      assert.equal(body.error, refusal);
      assert.equal(f.model.sessions, 0);
      assert.deepEqual(await f.store.listAgentMessages(), []);
    }
  }
});
