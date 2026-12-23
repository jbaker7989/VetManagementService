import test from "node:test";
import assert from "node:assert/strict";
import { createDrugCatalog } from "../lib/rx/drugCatalog.js";
import { validateRecommendation, renderRecommendation } from "../lib/rx/recommendation.js";
import { createRxAgent, RX_UNVERIFIABLE } from "../lib/rxAgent.js";
import { createApp } from "../server.js";
import { browserFetch, createTempStore, issueSession } from "./helpers/app.js";
import { serve } from "./helpers/audit-history.js";

const drug = {
  cfr: "21 CFR 520.304", name: "Carprofen tablets", activeIngredients: ["Carprofen"],
  route: "oral", prescriptionOnly: true, species: ["dog"],
  text: "Conditions of use in dogs—(1) Amount. 2 mg per pound (/lb) of body weight once daily.\n(2) Indications. Relief of pain.\n(3) Limitations. Use with care.",
  notices: [{ id: "synthetic", summary: "Monitor carefully after 4 mg/kg exposure." }],
};
const other = { ...drug, cfr: "21 CFR 520.999", name: "Otherdrug tablets", activeIngredients: ["Short", "Otherdrug"], status: "withdrawn" };
const catalog = createDrugCatalog({ catalog: { asOf: "2026-12-17", drugs: [drug, other] } });
const option = () => ({ cfr: drug.cfr, name: "Carprofen", route: "oral", rxOnly: true, species: ["dog"],
  labelAmountQuote: "2 mg per pound (/lb) of body weight once daily.", indicationsQuote: "Relief of pain.", cautions: [] });
const raw = () => ({ catalogAsOf: catalog.asOf, species: "dog", noApprovedOption: false, noApprovedOptionReason: null,
  options: [option()], questions: [], rejectedCount: 0 });
const validate = (value) => validateRecommendation(value, { catalog, species: "dog" });
function invalid(value, pattern) {
  const result = validate(value);
  assert.equal(result.recommendation, null);
  assert.match(result.errors.join("; "), pattern);
}

test("unit AC2: gabapentin in a clinical caution fails the whole response", () => {
  const value = raw();
  value.options[0].cautions = [{ text: "Consider gabapentin as an alternative.", source: "clinical-knowledge" }];
  invalid(value, /drug.*gabapentin/i);
});

for (const dose of ["5 mg/kg", "Use 4 mg per kg", "0.5 mcg/kg", "2 µg/kg", "3 mL/kg", "1 IU/kg", "2 g/kg"]) {
  test(`unit AC1: dose question is an error: ${dose}`, () => invalid({ ...raw(), questions: [dose] }, /dose/i));
}

test("unit AC1: clinical cautions and no-option reason cannot contain doses", () => {
  const value = raw();
  value.options[0].cautions = [{ text: "Use 4 mg per kg", source: "clinical-knowledge" }];
  invalid(value, /dose/i);
  invalid({ ...raw(), options: [], noApprovedOption: true, noApprovedOptionReason: "Try 5 mg/kg" }, /dose/i);
});

test("unit AC2: accepted drug name and ingredient are permitted, other names are not", () => {
  const value = raw();
  value.options[0].cautions = [{ text: "Verify CARPROFEN suitability.", source: "clinical-knowledge" }];
  value.questions = ["Has Carprofen tablets been used?"];
  assert.deepEqual(validate(value).errors, []);
  for (const name of ["Otherdrug", "Short", "trazodone", "amantadine"]) invalid({ ...raw(), questions: [`Consider ${name}?`] }, /drug/i);
  invalid({ ...raw(), options: [], noApprovedOption: true, noApprovedOptionReason: "Consider gabapentin." }, /drug/i);
  const rejected = { ...option(), cfr: other.cfr, name: other.name };
  invalid({ ...raw(), options: [option(), rejected], questions: ["Consider Otherdrug?"] }, /drug/i);
});

test("unit AC2: accepted options permit their distinct ingredients and each other's names", () => {
  const second = { ...other, status: "approved", name: "Otherdrug tablets", activeIngredients: ["Distinctingredient"] };
  const both = createDrugCatalog({ catalog: { asOf: catalog.asOf, drugs: [drug, second] } });
  const value = raw(); value.options.push({ ...option(), cfr: second.cfr, name: second.name });
  value.options[0].cautions = [{ text: "Verify Otherdrug and Distinctingredient interactions.", source: "clinical-knowledge" }];
  value.questions = ["Is Distinctingredient appropriate?"];
  const result = validateRecommendation(value, { catalog: both, species: "dog" });
  assert.deepEqual(result.errors, []);
  assert.equal(result.recommendation.options.length, 2);
  value.options[1].route = "invalid";
  const rejected = validateRecommendation(value, { catalog: both, species: "dog" });
  assert.equal(rejected.recommendation, null);
  assert.match(rejected.errors.join(";"), /distinctingredient/);
});

test("unit AC1: exact species-label or own notice dose cautions pass, invented notice rejects its option", () => {
  for (const text of [option().labelAmountQuote, drug.notices[0].summary]) {
    const value = raw();
    value.options[0].cautions = [{ text, source: "label" }];
    const result = validate(value);
    assert.deepEqual(result.errors, []);
    assert.equal(result.recommendation.options.length, 1);
  }
  const value = raw();
  value.options[0].cautions = [{ text: "Monitor after 9 mg/kg.", source: "label" }];
  const result = validate(value);
  assert.deepEqual(result.errors, []);
  assert.equal(result.recommendation.options.length, 0);
  assert.match(result.rejected[0].reason, /label caution/);
});

test("unit AC1/2: label exemption cannot authorize another drug or borrow another section's notice", () => {
  const ownNotice = "Consider gabapentin 4 mg/kg.";
  const source = createDrugCatalog({ catalog: { asOf: catalog.asOf, drugs: [
    { ...drug, notices: [{ summary: ownNotice }] }, { ...other, notices: [{ summary: "Monitor after 9 mg/kg exposure." }] },
  ] } });
  for (const text of [ownNotice, "Monitor after 9 mg/kg exposure."]) {
    const value = raw(); value.options[0].cautions = [{ text, source: "label" }];
    const result = validateRecommendation(value, { catalog: source, species: "dog" });
    if (text === ownNotice) {
      assert.equal(result.recommendation, null);
      assert.match(result.errors.join(";"), /drug.*gabapentin/);
    } else {
      assert.deepEqual(result.errors, []);
      assert.equal(result.recommendation.options.length, 0);
      assert.match(result.rejected[0].reason, /label caution/);
    }
  }
});

test("unit AC3: 300 characters and five entries pass; longer texts and sixth entries fail", () => {
  const value = raw();
  value.questions = Array(5).fill("x".repeat(300));
  value.options[0].cautions = Array(5).fill({ text: "x".repeat(300), source: "clinical-knowledge" });
  assert.deepEqual(validate(value).errors, []);
  invalid({ ...raw(), questions: ["x".repeat(301)] }, /300/);
  invalid({ ...raw(), questions: Array(6).fill("Question?") }, /5/);
  for (const cautions of [Array(6).fill({ text: "Verify.", source: "clinical-knowledge" }), [{ text: "x".repeat(301), source: "clinical-knowledge" }]]) {
    const long = raw(); long.options[0].cautions = cautions; invalid(long, /5|300/);
  }
  invalid({ ...raw(), options: [], noApprovedOption: true, noApprovedOptionReason: "x".repeat(301) }, /300/);
});

test("unit AC4: duplicate canonical citations are dropped and counted", () => {
  const value = raw(); value.options.push({ ...option(), cfr: "520.304" }); value.rejectedCount = 99;
  const result = validate(value);
  assert.deepEqual(result.errors, []);
  assert.equal(result.recommendation.options.length, 1);
  assert.equal(result.recommendation.rejectedCount, 1);
  assert.deepEqual(result.rejected, [{ index: 1, cfr: "520.304", reason: "duplicate citation" }]);
});

test("unit AC2: name snapshots include all sections and cannot mutate the catalog", () => {
  const large = createDrugCatalog({ catalog: { asOf: catalog.asOf, drugs: Array.from({ length: 12 }, (_, i) => ({ ...other, cfr: `21 CFR 520.${i}`, name: `Drug${i}`, activeIngredients: [`Ingredient${i}`] })) } });
  const names = large.names();
  assert.equal(names.length, 12);
  assert.ok(Object.isFrozen(names));
  assert.ok(Object.isFrozen(names[11]));
  assert.ok(Object.isFrozen(names[11].activeIngredients));
  assert.throws(() => names[11].activeIngredients.push("Wrong"), TypeError);
  assert.deepEqual(large.get("520.11").activeIngredients, ["Ingredient11"]);
});

test("unit AC2: literal whole-word matching handles short names, punctuation and combinations", async () => {
  const { drugNameIndex, namedDrugs } = await import("../lib/rx/drugNames.js");
  const names = drugNameIndex(catalog);
  assert.deepEqual(namedDrugs("SHORT; (Gabapentin), Carprofen.", names), new Set(["carprofen", "short", "gabapentin"]));
  assert.deepEqual(namedDrugs("shortage gabapentinoid supercarprofen Carprofen2 préshort shorté", names), new Set());
  const combined = createDrugCatalog({ catalog: { asOf: catalog.asOf, drugs: [{ ...drug, name: "Alpha and Beta tablets", activeIngredients: undefined }] } });
  assert.deepEqual(namedDrugs("Alpha, beta.", drugNameIndex(combined)), new Set(["alpha", "beta"]));
  assert.deepEqual(namedDrugs("A+B (test).", new Set(["a+b", "a.b"])), new Set(["a+b"]));
});

const reviewOther = { ...other, status: "approved" };
const reviewCatalog = createDrugCatalog({ catalog: { asOf: catalog.asOf, drugs: [drug, reviewOther] } });
const badQuoteSibling = (text) => ({ ...option(), cfr: reviewOther.cfr, name: reviewOther.name,
  labelAmountQuote: "Invented amount.", cautions: [{ text, source: "clinical-knowledge" }] });
const steroid = { ...drug, name: "Prednisolone tablets", activeIngredients: ["Prednisolone"] };
const genericCatalog = createDrugCatalog({ catalog: { asOf: catalog.asOf, drugs: [steroid,
  ...["Glucose and glycine", "Lincomycin tablets and syrup", "Insulin", "Iron", "Zinc", "Copper"].map((name, i) =>
    ({ ...drug, cfr: `21 CFR 520.${900 + i}`, name, activeIngredients: [] })),
] } });
const monitoringResponse = () => ({ ...raw(), options: [{ ...option(), name: steroid.name,
  cautions: [{ text: "Monitor blood glucose.", source: "clinical-knowledge" }] }] });

test("unit review AC1/2: bad-quote sibling's own-drug and dose cautions do not fail visible output", () => {
  for (const text of ["Verify Otherdrug suitability.", "Otherdrug 4 mg/kg."]) {
    const result = validateRecommendation({ ...raw(), options: [option(), badQuoteSibling(text)] }, { catalog: reviewCatalog, species: "dog" });
    assert.deepEqual(result.errors, []);
    assert.equal(result.recommendation.options.length, 1);
    assert.equal(result.recommendation.rejectedCount, 1);
    assert.match(result.rejected[0].reason, /labelAmountQuote/);
    assert.doesNotMatch(renderRecommendation(result.recommendation), /Otherdrug|4 mg/);
  }
  for (const cautions of [Array(6).fill({ text: "Check.", source: "clinical-knowledge" }),
    [{ text: "x".repeat(301), source: "clinical-knowledge" }]]) {
    const sibling = { ...badQuoteSibling("Check."), cautions };
    const result = validateRecommendation({ ...raw(), options: [option(), sibling] }, { catalog: reviewCatalog, species: "dog" });
    assert.equal(result.recommendation, null);
    assert.match(result.errors.join(";"), /5|300/);
  }
});

test("unit review AC2: glucose monitoring and syrup pass; insulin and gabapentin still fail", () => {
  const value = monitoringResponse();
  value.questions = ["Which syrup formulation was previously used?"];
  const result = validateRecommendation(value, { catalog: genericCatalog, species: "dog" });
  assert.deepEqual(result.errors, []);
  assert.equal(result.recommendation.options.length, 1);
  for (const name of ["insulin", "gabapentin", "iron", "zinc", "copper"]) {
    const unsafe = monitoringResponse(); unsafe.options[0].cautions[0].text = `Consider ${name}.`;
    const rejected = validateRecommendation(unsafe, { catalog: genericCatalog, species: "dog" });
    assert.equal(rejected.recommendation, null);
    assert.match(rejected.errors.join(";"), new RegExp(`drug ${name}`));
  }
});

test("unit review AC2: exclusions affect only exact detection entries, never catalog lookup", async () => {
  const { drugNameIndex, namedDrugs } = await import("../lib/rx/drugNames.js");
  const names = drugNameIndex(genericCatalog);
  assert.equal(names.has("glucose"), false);
  assert.equal(names.has("syrup"), false);
  assert.deepEqual(namedDrugs("Glucose and glycine", names), new Set(["glucose and glycine", "glycine"]));
  assert.equal(genericCatalog.get("520.900").name, "Glucose and glycine");
  assert.equal(genericCatalog.get("520.901").name, "Lincomycin tablets and syrup");
  const bundled = createDrugCatalog(); const bundledNames = drugNameIndex(bundled);
  for (const name of ["glucose", "syrup"]) assert.equal(bundledNames.has(name), false);
  for (const name of ["insulin", "gabapentin", "iron", "zinc", "copper"]) assert.equal(bundledNames.has(name), true);
});

const patient = { id: "p-0001", name: "Synthetic Rex", species: "dog", owner: { name: "Synthetic Owner" } };
const visit = { id: "v-0001", patientId: patient.id, intakeType: "walk-in", status: "checked-in", medications: [] };
const executor = { type: "system", id: "agent-executor", clinicId: null, role: "service" };
function fakeSession(answers) {
  const prompts = [];
  return { prompts, factory: async () => {
    let listener;
    return { subscribe(fn) { listener = fn; return () => { listener = null; }; },
      async prompt(prompt) {
        prompts.push(prompt);
        listener?.({ type: "message_start", message: { role: "assistant" } });
        listener?.({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: JSON.stringify(answers[Math.min(prompts.length - 1, answers.length - 1)]) } });
      }, dispose() {} };
  } };
}

test("integration review AC1/2: rejected option caution requires no retry and is durably excluded", async (t) => {
  const temp = await createTempStore({ patients: [patient], visits: [visit] }); t.after(() => temp.close());
  const fake = fakeSession([{ ...raw(), options: [option(), badQuoteSibling("Otherdrug 4 mg/kg.")] }]);
  const rx = createRxAgent({ store: temp.store, catalog: reviewCatalog, executor, sessionFactory: fake.factory });
  const result = await rx.consult({ patientId: patient.id, visitId: visit.id, question: "Options?", initiator: { type: "anonymous" } });
  assert.equal(result.ok, true);
  assert.equal(result.recommendation.rejectedCount, 1);
  assert.equal(fake.prompts.length, 1);
  assert.doesNotMatch(result.answer, /Otherdrug|4 mg/);
  const rows = await temp.store.listAgentMessages();
  assert.deepEqual(rows.map(row => row.kind), ["request", "response", "validation"]);
  assert.deepEqual(JSON.parse(rows[2].content).errors, []);
  assert.deepEqual(await temp.store.verifyAgentMessages(), { ok: true, count: 3 });
});

test("end-to-end review AC2: Ask Rx shows glucose monitoring but withholds insulin and gabapentin", async (t) => {
  const temp = await createTempStore({ patients: [patient], visits: [visit] });
  const value = monitoringResponse(); const fake = fakeSession([value]);
  const rx = createRxAgent({ store: temp.store, catalog: genericCatalog, executor, sessionFactory: fake.factory });
  const running = await serve(createApp({ dataStore: temp.store, rxAgent: rx, rxCatalog: genericCatalog,
    rxEnablement: { status: async () => ({ enabled: true }) }, env: {} }));
  t.after(async () => { await running.close(); await temp.close(); });
  const fetch = browserFetch(running.base); const sessionId = await issueSession({ fetch });
  const post = () => fetch(`/api/visits/${visit.id}/rx-consultations`, { method: "POST",
    headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify({ sessionId, question: "Options?" }) });
  const success = await post(); assert.equal(success.status, 200);
  assert.match((await success.json()).answer, /Monitor blood glucose\./);
  assert.equal(fake.prompts.length, 1);
  for (const name of ["insulin", "gabapentin"]) {
    value.options[0].cautions[0].text = `Consider ${name}.`;
    const denied = await post(); assert.equal(denied.status, 422);
    const body = await denied.json(); assert.equal(body.error, RX_UNVERIFIABLE);
    assert.doesNotMatch(JSON.stringify(body), /insulin|gabapentin/);
  }
  assert.equal(fake.prompts.length, 5);
});

test("integration AC1: unsafe free text retries once with durable SQLite validation evidence", async (t) => {
  const temp = await createTempStore({ patients: [patient], visits: [visit] }); t.after(() => temp.close());
  const fake = fakeSession([{ ...raw(), questions: ["Use 5 mg/kg?"] }, raw()]);
  const rx = createRxAgent({ store: temp.store, catalog, executor, sessionFactory: fake.factory });
  const result = await rx.consult({ patientId: patient.id, visitId: visit.id, question: "Options?", initiator: { type: "anonymous" } });
  assert.equal(result.ok, true);
  assert.equal(fake.prompts.length, 2);
  assert.match(fake.prompts[1], /questions.*dose/i);
  assert.doesNotMatch(result.answer, /5 mg/);
  const rows = await temp.store.listAgentMessages();
  assert.deepEqual(rows.map(row => row.kind), ["request", "response", "validation", "request", "response", "validation"]);
  assert.match(JSON.parse(rows[2].content).errors.join(";"), /dose/i);
  assert.deepEqual(await temp.store.verifyAgentMessages(), { ok: true, count: 6 });
  assert.deepEqual((await temp.store.listAuditEvents({ action: "rx.validation" })).map(row => row.outcome), ["failure", "success"]);
});

test("end-to-end AC1: Ask Rx HTTP with repeated unsafe replies returns only unverifiable 422", async (t) => {
  const temp = await createTempStore({ patients: [patient], visits: [visit] });
  const value = raw(); value.options[0].cautions = [{ text: "Consider gabapentin 10 mg/kg.", source: "clinical-knowledge" }];
  const fake = fakeSession([value]);
  const rx = createRxAgent({ store: temp.store, catalog, executor, sessionFactory: fake.factory });
  const running = await serve(createApp({ dataStore: temp.store, rxAgent: rx, rxCatalog: catalog,
    rxEnablement: { status: async () => ({ enabled: true }) }, env: {} }));
  t.after(async () => { await running.close(); await temp.close(); });
  const fetch = browserFetch(running.base);
  const sessionId = await issueSession({ fetch });
  const response = await fetch(`/api/visits/${visit.id}/rx-consultations`, { method: "POST",
    headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify({ sessionId, question: "Options?" }) });
  assert.equal(response.status, 422);
  const body = await response.json(); assert.equal(body.error, RX_UNVERIFIABLE);
  assert.doesNotMatch(JSON.stringify(body), /gabapentin|10 mg/i);
  assert.equal(fake.prompts.length, 2);
  assert.equal((await temp.store.listAgentMessages()).at(-1).kind, "error");
});
