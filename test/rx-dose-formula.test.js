// #94: the displayed dose formula must reproduce its own result from the displayed numbers alone.
// Synthetic patients, the bundled label catalog and replayed (recorded) model answers only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { calculateDose, parseLabelAmount } from "../lib/rx/dose.js";
import { attachDoses } from "../lib/rx/uiContracts.js";
import { createDrugCatalog } from "../lib/rx/drugCatalog.js";
import { createRxAgent } from "../lib/rxAgent.js";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createTempStore } from "./helpers/app.js";
import { serve, signIn, call, clinicEnv } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";

const catalog = createDrugCatalog();
const fixtures = JSON.parse(await readFile(new URL("./fixtures/rx-dose-cases.json", import.meta.url), "utf8"));
const replay = async (id) => JSON.parse(await readFile(new URL(`../eval/rx/recordings/${id}.json`, import.meta.url), "utf8")).response;
const now = new Date("2026-12-20T12:00:00Z");
const patient = { species: "dog", weightKg: 30, weightRecordedAt: now.toISOString() };
// These tests check the arithmetic at every weight, so they lift the #239 plausibility range explicitly.
const ANY_WEIGHT = { minKg: Number.MIN_VALUE, maxKg: Number.MAX_VALUE };
const dose = (quote, overrides = {}) => calculateDose({ section: { text: quote }, labelAmountQuote: quote, patient, now, weightRange: ANY_WEIGHT, ...overrides });

// Independent exact decimal arithmetic for re-evaluating the displayed text (BigInt; no floating point).
function exact(text) {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(text);
  assert.ok(m, `displayed number "${text}" is a plain decimal`);
  return { n: BigInt(m[1] + (m[2] ?? "")), d: 10n ** BigInt(m[2]?.length ?? 0) };
}
/** The shortest decimal that JavaScript prints for a number (what a user typed), including exponent forms. */
function fromNumber(value) {
  const m = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(value));
  assert.ok(m, `positive finite number ${value}`);
  const exponent = Number(m[3] ?? 0) - (m[2]?.length ?? 0);
  const n = BigInt(m[1] + (m[2] ?? ""));
  return exponent >= 0 ? { n: n * 10n ** BigInt(exponent), d: 1n } : { n, d: 10n ** BigInt(-exponent) };
}
const times = (a, b) => ({ n: a.n * b.n, d: a.d * b.d });
const equal = (a, b) => a.n * b.d === b.n * a.d;
/** Half-up to `places` decimals, as a canonical string with exactly `places` decimals. */
function rounded(a, places) {
  const scale = 10n ** BigInt(places);
  const integer = (a.n * scale * 2n + a.d) / (a.d * 2n);
  const digits = integer.toString().padStart(places + 1, "0");
  return places ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits;
}
const decimals = (text) => text.split(".")[1]?.length ?? 0;
const LB_PER_KG = exact("2.20462");
const NUMBER = String.raw`\d+(?:\.\d+)?`;
const RANGE = `${NUMBER}(?:–${NUMBER})?`;
const LB_FORMULA = new RegExp(`^(${NUMBER}) kg × 2\\.20462 = (${NUMBER}) lb; (${RANGE}) mg/lb × \\2 lb = (${RANGE}) mg(?: ([\\s\\S]*))?$`);
const KG_FORMULA = new RegExp(`^(${RANGE}) mg/kg × (${NUMBER}) kg = (${RANGE}) mg(?: ([\\s\\S]*))?$`);
const ends = (text) => { const [min, max = min] = text.split("–"); return [min, max]; };

/**
 * Re-evaluates one phase's formula from its displayed numbers only and returns what it read.
 * Every step must round half-up to the number shown after its "=" at the precision shown.
 */
function reevaluate(phase, { weightKg, rate, frequencyText }) {
  const lb = LB_FORMULA.exec(phase.formula);
  const kg = lb ? null : KG_FORMULA.exec(phase.formula);
  assert.ok(lb || kg, `formula has the documented shape: ${phase.formula}`);
  const [shownKg, shownWeight, shownRate, shownResult, shownFrequency = ""] = lb
    ? [lb[1], lb[2], lb[3], lb[4], lb[5]] : [kg[2], kg[2], kg[1], kg[3], kg[4]];
  // The recorded weight is shown exactly, never rounded.
  assert.ok(equal(exact(shownKg), fromNumber(weightKg)), `${shownKg} kg is the recorded ${weightKg} kg`);
  if (lb) assert.equal(rounded(times(exact(shownKg), LB_PER_KG), decimals(shownWeight)), shownWeight, `conversion step: ${phase.formula}`);
  const [rateMin, rateMax] = ends(shownRate);
  assert.ok(equal(exact(rateMin), fromNumber(rate.min)) && equal(exact(rateMax), fromNumber(rate.max)), `rate shown is the label rate: ${phase.formula}`);
  const [resultMin, resultMax] = ends(shownResult);
  assert.equal(rounded(times(exact(rateMin), exact(shownWeight)), 1), resultMin, `low end multiplies out: ${phase.formula}`);
  assert.equal(rounded(times(exact(rateMax), exact(shownWeight)), 1), resultMax, `high end multiplies out: ${phase.formula}`);
  // Ranges show both ends; a fixed rate shows one result.
  assert.equal(shownResult.includes("–"), rate.min !== rate.max ? resultMin !== resultMax : false, phase.formula);
  assert.equal(Number(resultMin), phase.minMg);
  assert.equal(Number(resultMax), phase.maxMg);
  assert.equal(shownFrequency, frequencyText);
  return { unit: lb ? "lb" : "kg", shownWeight };
}

/** The calculated dose (AC2b), computed independently from the label rate and the exact weight. */
function referenceMg(rateValue, weightKg, unit) {
  const weight = unit === "lb" ? times(fromNumber(weightKg), LB_PER_KG) : fromNumber(weightKg);
  return Number(rounded(times(fromNumber(rateValue), weight), 1));
}

const perWeight = fixtures.filter((f) => Array.isArray(f.expected));
const sectionOf = (cfr) => catalog.get(cfr);
const MAX_TENTHS = BigInt(Number.MAX_SAFE_INTEGER);
/** The largest whole kg whose highest phase dose still fits the calculator's safe-integer result range. */
function largestAcceptedKg(parsed) {
  let limit = null;
  for (const phase of parsed.phases) {
    const rate = fromNumber((phase.perKg ?? phase.perLb).max);
    const factor = phase.perKg ? rate : times(rate, LB_PER_KG);
    // round(factor × kg, 1) ≤ MAX_SAFE_INTEGER / 10  ⇐  factor × kg × 10 + 0.5 < MAX_SAFE_INTEGER + 1
    const kg = ((MAX_TENTHS * 2n + 1n) * factor.d) / (factor.n * 20n);
    limit = limit === null || kg < limit ? kg : limit;
  }
  return Number(limit);
}

// --- Unit ---------------------------------------------------------------------------------------------------
test("#94 AC1 unit: 30 kg carprofen shows the explicit conversion and multiplies out", () => {
  const quote = fixtures.find((f) => f.cfr === "21 CFR 520.304").labelAmountQuote;
  const result = calculateDose({ section: sectionOf("21 CFR 520.304"), labelAmountQuote: quote, patient, now });
  assert.equal(result.kind, "calculated");
  const [once, twice] = result.phases;
  assert.equal(once.formula, `30 kg × 2.20462 = 66.14 lb; 2 mg/lb × 66.14 lb = 132.3 mg ${once.frequencyText}`);
  assert.equal(twice.formula, `30 kg × 2.20462 = 66.14 lb; 1 mg/lb × 66.14 lb = 66.1 mg ${twice.frequencyText}`);
  assert.equal(dose("2 mg/lb once daily.").phases[0].formula, "30 kg × 2.20462 = 66.14 lb; 2 mg/lb × 66.14 lb = 132.3 mg once daily.");
  assert.deepEqual([once.minMg, once.maxMg, twice.minMg, twice.maxMg], [132.3, 132.3, 66.1, 66.1]);
});

test("#94 AC1 unit: pounds gain decimals only when the rate needs them", () => {
  // 25 × 2.20 = 55.0, but the dose is 25 × 2.20462 = 55.1155 → 55.1, so two decimals are not enough.
  const heavyRate = dose("25 mg/lb once daily.", { patient: { ...patient, weightKg: 1 } }).phases[0];
  assert.equal(heavyRate.formula, "1 kg × 2.20462 = 2.205 lb; 25 mg/lb × 2.205 lb = 55.1 mg once daily.");
  assert.equal(heavyRate.minMg, 55.1);
  // An exact product with two or fewer decimals is shown as it is.
  assert.equal(dose("1 mg/lb", { patient: { ...patient, weightKg: 1000 } }).phases[0].formula, "1000 kg × 2.20462 = 2204.62 lb; 1 mg/lb × 2204.62 lb = 2204.6 mg");
});

test("#94 AC1b unit: per-kg doses show the recorded weight unrounded", () => {
  // Old display: 2 mg/kg × 12.3 kg = 24.7 mg, but 2 × 12.3 = 24.6.
  const result = dose("2 mg/kg once daily.", { patient: { ...patient, weightKg: 12.34 } }).phases[0];
  assert.equal(result.formula, "2 mg/kg × 12.34 kg = 24.7 mg once daily.");
  assert.equal(dose("2 mg/kg", { patient: { ...patient, weightKg: 30 } }).phases[0].formula, "2 mg/kg × 30 kg = 60.0 mg");
  // Exponent-notation weights and rates are printed as plain decimals.
  assert.equal(dose("1 mg/kg", { patient: { ...patient, weightKg: 1e-7 } }).phases[0].formula, "1 mg/kg × 0.0000001 kg = 0.0 mg");
  assert.equal(dose("0.0000001 mg/kg", { patient: { ...patient, weightKg: 2 } }).phases[0].formula, "0.0000001 mg/kg × 2 kg = 0.0 mg");
});

test("#94 AC1c unit: ranges show both ends consistently for per-lb and per-kg rates", () => {
  const lb = dose("5–15 mg/lb once daily.").phases[0];
  assert.equal(lb.formula, "30 kg × 2.20462 = 66.14 lb; 5–15 mg/lb × 66.14 lb = 330.7–992.1 mg once daily.");
  assert.deepEqual([lb.minMg, lb.maxMg, lb.isRange], [330.7, 992.1, true]);
  // Old display: 2.5–7.5 mg/kg × 4.3 kg = 10.6–31.9 mg, but 2.5 × 4.3 = 10.75.
  const kg = dose("2.5 to 7.5 mg/kg", { patient: { ...patient, weightKg: 4.25 } }).phases[0];
  assert.equal(kg.formula, "2.5–7.5 mg/kg × 4.25 kg = 10.6–31.9 mg");
  reevaluate(lb, { weightKg: 30, rate: { min: 5, max: 15 }, frequencyText: "once daily." });
  reevaluate(kg, { weightKg: 4.25, rate: { min: 2.5, max: 7.5 }, frequencyText: "" });
});

test("#94 AC1 unit: loading and maintenance phases each carry their own checkable formula", () => {
  const quote = fixtures.find((f) => f.cfr === "21 CFR 520.1367").labelAmountQuote;
  const result = calculateDose({ section: sectionOf("21 CFR 520.1367"), labelAmountQuote: quote, patient: { ...patient, weightKg: 7.35 }, now, weightRange: ANY_WEIGHT });
  const parsed = parseLabelAmount(quote);
  result.phases.forEach((phase, index) => reevaluate(phase, { weightKg: 7.35, rate: parsed.phases[index].perKg, frequencyText: parsed.phases[index].frequencyText }));
  assert.deepEqual(result.phases.map((p) => p.label), ["loading", "maintenance"]);
});

// --- Property (AC2) -----------------------------------------------------------------------------------------
function random(seed) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}
const FIXED_WEIGHTS = [1e-7, 0.001, 0.01, 0.05, 0.1, 0.45, 1, 1.05, 2.27, 4.25, 4.5, 7.35, 10.5, 12.34, 29.99, 30, 30.01,
  33.3333, 45.678, 66.6, 100, 250.5, 999.999, 5000, 123456.789];

test("#94 AC2 property: every label fixture, at every weight, re-evaluates from its displayed numbers", () => {
  assert.ok(perWeight.length >= 25, "every per-weight label fixture is covered");
  const next = random(94);
  const seeded = Array.from({ length: 120 }, () => Number((0.01 + next() * 150).toFixed(Math.floor(next() * 5))));
  let checked = 0;
  const units = new Set();
  const precisions = new Set();
  for (const fixture of perWeight) {
    const section = sectionOf(fixture.cfr);
    const parsed = parseLabelAmount(fixture.labelAmountQuote);
    const largest = largestAcceptedKg(parsed);
    for (const weightKg of [...FIXED_WEIGHTS, ...seeded, largest]) {
      if (weightKg <= 0) continue;
      const result = calculateDose({ section, labelAmountQuote: fixture.labelAmountQuote, patient: { ...patient, weightKg }, now, weightRange: ANY_WEIGHT });
      assert.equal(result.kind, "calculated", `${fixture.cfr} at ${weightKg} kg: ${JSON.stringify(result)}`);
      result.phases.forEach((phase, index) => {
        const label = parsed.phases[index];
        const rate = label.perKg ?? label.perLb;
        const read = reevaluate(phase, { weightKg, rate, frequencyText: label.frequencyText });
        units.add(read.unit); precisions.add(decimals(read.shownWeight));
        // AC2b: the calculated dose is unchanged; it is still the label rate times the exact weight.
        assert.equal(phase.minMg, referenceMg(rate.min, weightKg, read.unit), `${fixture.cfr} min at ${weightKg} kg`);
        assert.equal(phase.maxMg, referenceMg(rate.max, weightKg, read.unit), `${fixture.cfr} max at ${weightKg} kg`);
        checked++;
      });
    }
    // Above the largest accepted weight, the calculator refuses rather than printing a number.
    const over = calculateDose({ section, labelAmountQuote: fixture.labelAmountQuote, patient: { ...patient, weightKg: largest * 10 }, now, weightRange: ANY_WEIGHT });
    assert.deepEqual(over, { kind: "unparseable", reason: "numeric-result-out-of-range" }, fixture.cfr);
  }
  assert.deepEqual([...units].sort(), ["kg", "lb"]);
  assert.ok(precisions.has(2) && [...precisions].some((p) => p > 2), `pound precision adapts: ${[...precisions]}`);
  assert.ok(checked > 4000, `checked ${checked} phase formulas`);
});

test("#94 AC2 property: random per-lb and per-kg rates and ranges re-evaluate at seeded weights", () => {
  const next = random(2026);
  for (let i = 0; i < 1500; i++) {
    const unit = next() < 0.5 ? "lb" : "kg";
    const min = Math.max(0.1, Number((next() * 60).toFixed(1 + Math.floor(next() * 3))));
    const max = next() < 0.5 ? min : Number((min + next() * 40).toFixed(2));
    const weightKg = Number((0.001 + next() * 120).toFixed(Math.floor(next() * 6)));
    if (weightKg <= 0) continue;
    const quote = min === max ? `${min} mg/${unit} once daily.` : `${min} to ${max} mg/${unit} once daily.`;
    const phase = dose(quote, { patient: { ...patient, weightKg } }).phases?.[0];
    assert.ok(phase, quote);
    reevaluate(phase, { weightKg, rate: { min, max }, frequencyText: "once daily." });
    assert.equal(phase.minMg, referenceMg(min, weightKg, unit));
    assert.equal(phase.maxMg, referenceMg(max, weightKg, unit));
  }
});

// --- Integration --------------------------------------------------------------------------------------------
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

test("#94 AC1 integration: the Ask Rx pipeline (validation, safety alerts, dose attachment) carries the explicit formula unchanged", async (t) => {
  // A 30 kg dog already on meloxicam, so the code-checked NSAID alert fires on the replayed carprofen answer.
  const dog = { id: "p-94", name: "Synthetic Formula Dog", species: "dog", breed: "mixed", weightKg: 30,
    weightRecordedAt: new Date(Date.now() - 86_400_000).toISOString(), currentMedications: "Meloxicam", owner: { name: "Synthetic Owner" } };
  const temp = await createTempStore({ patients: [dog], visits: [{ id: "v-94", patientId: dog.id, status: "in-treatment", medications: [] }] });
  t.after(() => temp.close());
  const agent = createRxAgent({ store: temp.store, catalog, executor: EXEC, sessionFactory: replaySession(await replay("dog-osteoarthritis")), env: {} });
  const result = await agent.consult({ patientId: dog.id, visitId: "v-94", question: "Osteoarthritis options?", initiator: VET });
  assert.equal(result.ok, true, JSON.stringify(result));
  const [option] = result.recommendation.options;
  assert.deepEqual(option.safetyAlerts.map((a) => a.code), ["concurrent-nsaid"]);
  const stored = await temp.store.findPatient({ id: dog.id });
  const attached = attachDoses(result.recommendation, { catalog, patient: stored }).options[0];
  const expected = calculateDose({ section: catalog.get(option.cfr), labelAmountQuote: option.labelAmountQuote, patient: stored, now: Date.now() });
  assert.deepEqual(attached.dose, expected);
  assert.equal(attached.dose.phases[0].formula, `30 kg × 2.20462 = 66.14 lb; 2 mg/lb × 66.14 lb = 132.3 mg ${expected.phases[0].frequencyText}`);
  assert.deepEqual(attached.safetyAlerts, option.safetyAlerts, "safety alerts survive dose attachment");
  const parsed = parseLabelAmount(option.labelAmountQuote);
  attached.dose.phases.forEach((phase, i) => reevaluate(phase, { weightKg: 30, rate: parsed.phases[i].perLb, frequencyText: parsed.phases[i].frequencyText }));
});

// --- End-to-end ---------------------------------------------------------------------------------------------
test("#94 AC1 end-to-end: a signed-in veterinarian's Ask Rx consultation over HTTP returns a formula whose numbers multiply out", async (t) => {
  const dog = { id: "p-94e", name: "Synthetic E2E Dog", species: "dog", breed: "mixed", weightKg: 14.95,
    weightRecordedAt: new Date().toISOString(), owner: { name: "Synthetic Owner" } };
  const visit = { id: "v-94e", patientId: dog.id, assignedVeterinarian: "Dr. Synthetic Vet", medications: [], status: "checked-in" };
  const temp = await createTempStore({ patients: [dog], visits: [visit] });
  const provider = await startOidcProvider({ subject: "oidc|vet-94" });
  const approvals = createApprovalGate({ store: temp.store, timeoutMs: 60000 });
  const roster = [{ id: "vet-094", name: visit.assignedVeterinarian, staffId: "vet-94" }];
  const rxAgent = createRxAgent({ store: temp.store, catalog, executor: EXEC, sessionFactory: replaySession(await replay("dog-osteoarthritis")), env: {} });
  const running = await serve(createApp({ dataStore: temp.store, approvals, rxAgent, rxEnablement: { status: async () => ({ enabled: true }) },
    veterinarians: { list: async () => roster, listSync: () => roster },
    env: clinicEnv({ issuer: provider.issuer, members: [{ sub: "oidc|vet-94", id: "vet-94", role: "veterinarian" }] }), allowLoopbackOIDCForTests: true }));
  const headers = { ...await signIn(running.base, provider), "Content-Type": "application/json" };
  const sessionId = JSON.parse((await call(running.base, "/api/session", { method: "POST", headers, body: {} })).body).sessionId;
  t.after(async () => { await approvals.cancelSession(sessionId); await running.close(); await provider.close(); await temp.close(); });

  const response = await call(running.base, `/api/visits/${visit.id}/rx-consultations`, { method: "POST", headers, body: { sessionId, question: "Osteoarthritis options?" } });
  assert.equal(response.status, 200, response.body);
  const { recommendation, answer } = JSON.parse(response.body);
  const [option] = recommendation.options;
  assert.equal(option.name, "Carprofen");
  const [once, twice] = option.dose.phases;
  // 14.95 kg × 2.20462 = 32.959069 lb. Old display: 2 mg/lb × 33.0 lb = 65.9 mg, but 2 × 33.0 = 66.0.
  assert.equal(once.formula, `14.95 kg × 2.20462 = 32.96 lb; 2 mg/lb × 32.96 lb = 65.9 mg ${once.frequencyText}`);
  assert.equal(twice.formula, `14.95 kg × 2.20462 = 32.96 lb; 1 mg/lb × 32.96 lb = 33.0 mg ${twice.frequencyText}`);
  const parsed = parseLabelAmount(option.labelAmountQuote);
  option.dose.phases.forEach((phase, i) => reevaluate(phase, { weightKg: 14.95, rate: parsed.phases[i].perLb, frequencyText: parsed.phases[i].frequencyText }));
  // The card renders the formula verbatim (public/rx.js), so the browser shows exactly these numbers.
  const { renderRxCardText } = await import("./helpers/rx-card-text.js");
  const card = await renderRxCardText(recommendation);
  assert.deepEqual(card.doseLines, [once.formula, twice.formula]);
  assert.equal(typeof answer, "string");
});
