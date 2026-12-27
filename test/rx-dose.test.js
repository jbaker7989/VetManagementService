import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { parseLabelAmount, calculateDose, suggestTablets, RX_WEIGHT_MAX_AGE_DAYS } from "../lib/rx/dose.js";
import { patientFields } from "../lib/schema.js";
import { createTempStore, startTestApp } from "./helpers/app.js";

const catalog = JSON.parse(await readFile(new URL("../agent-home/rx/fda-approved-drugs.json", import.meta.url), "utf8"));
const fixtures = JSON.parse(await readFile(new URL("./fixtures/rx-dose-cases.json", import.meta.url), "utf8"));
const sectionOf = (cfr) => catalog.drugs.find((d) => d.cfr === `21 CFR ${cfr}`);
const now = new Date("2026-12-20T12:00:00Z");
const patient = { species: "dog", weightKg: 30, weightRecordedAt: now.toISOString() };
const dose = (quote, overrides = {}) => calculateDose({ section: { text: quote }, labelAmountQuote: quote, patient, now, ...overrides });
const tabletSection = (text) => ({ text: `(a) Specifications. ${text}\n(b) Sponsor. None.\n(c) Conditions of use. 99 mg tablets.` });

// Handwritten seeded generator; no property-testing dependency.
function random(seed = 47) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

test("unit: real catalog fixtures remain verbatim and cover 30+ dog/cat sections", () => {
  assert.ok(new Set(fixtures.map((f) => f.cfr)).size >= 30);
  assert.ok(fixtures.filter((f) => !Array.isArray(f.expected)).length >= 5);
  assert.ok(fixtures.some((f) => f.species.includes("cat")));
  for (const f of fixtures) {
    const section = catalog.drugs.find((d) => d.cfr === f.cfr);
    assert.ok(section.text.includes(f.labelAmountQuote), f.cfr);
    const parsed = parseLabelAmount(f.labelAmountQuote);
    if (Array.isArray(f.expected)) {
      assert.equal(parsed.kind, "per-weight", `${f.cfr}: ${JSON.stringify(parsed)}`);
      assert.equal(parsed.unit, "mg");
      assert.deepEqual(parsed.phases.map(({ label, perKg, perLb }) => ({ label, perKg, perLb })), f.expected, f.cfr);
    } else assert.deepEqual(parsed, f.expected, f.cfr);
  }
});

test("unit: ranges, spellings and paired units; frequency remains verbatim", () => {
  for (const text of ["1–2 mg/kg", "1-2 mg per kilogram", "1 to 2 milligrams per kilogram (kg)"]) {
    assert.deepEqual(parseLabelAmount(`${text} once daily.`).perKg, { min: 1, max: 2 });
  }
  const parsed = parseLabelAmount("5 mg/kg (2.27 mg/lb) body weight once daily for 3 days.");
  assert.equal(parsed.frequencyText, "once daily for 3 days.");
  assert.equal(parsed.phases[0].frequencyText, "once daily for 3 days.");
  const load = parseLabelAmount(fixtures.find((f) => f.cfr.endsWith(" 520.1367")).labelAmountQuote);
  assert.equal(load.phases[0].frequencyText, "on the first day of treatment.");
  assert.equal(load.phases[1].frequencyText, "once daily.");
});

test("unit: explicit alternative schedules remain separate and never summed", () => {
  const result = dose("2 mg/lb once daily or 1 mg/lb twice daily.");
  assert.equal(result.kind, "calculated");
  assert.deepEqual(result.phases.map((p) => [p.minMg, p.frequencyText]), [[132.3, "once daily"], [66.1, "twice daily."]]);
});

test("unit: exact conversion, displayed formula, half-up decimals and loading phases", () => {
  const result = dose("2 mg/lb once daily.");
  assert.equal(result.phases[0].minMg, 132.3);
  assert.equal(result.phases[0].formula, "30 kg × 2.20462 = 66.14 lb; 2 mg/lb × 66.14 lb = 132.3 mg once daily."); // #94
  assert.equal(dose("1 mg/kg", { patient: { ...patient, weightKg: 1.05 } }).phases[0].minMg, 1.1);
  assert.equal(dose("0.1 mg/kg", { patient: { ...patient, weightKg: 10.5 } }).phases[0].minMg, 1.1);
  const quote = fixtures.find((f) => f.cfr.endsWith(" 520.1367")).labelAmountQuote;
  assert.deepEqual(dose(quote).phases.map((p) => [p.label, p.minMg]), [["loading", 6], ["maintenance", 3]]);
});

test("unit: missing, invalid, future and stale patient weights cannot yield a number", () => {
  for (const p of [{}, { weightKg: 10 }, { ...patient, weightKg: 0 }, { ...patient, weightKg: -2 },
    { ...patient, weightKg: "30" }, { ...patient, weightKg: Infinity }, { ...patient, weightKg: NaN },
    { ...patient, weightRecordedAt: "yesterday" }, { ...patient, weightRecordedAt: "2026-12-21T00:00:00Z" },
    { ...patient, weightRecordedAt: "2026-11-20T11:59:59.999Z" }]) {
    assert.equal(dose("1 mg/kg", { patient: p }).kind, "unparseable");
  }
  assert.equal(dose("1 mg/kg", { patient: { ...patient, weightRecordedAt: "2026-11-20T12:00:00Z" } }).kind, "calculated");
  assert.equal(dose("1 mg/kg", { maxAgeDays: 0 }).kind, "calculated");
  assert.equal(dose("1 mg/kg", { maxAgeDays: -1 }).kind, "unparseable");
  assert.equal(dose("1 mg/kg", { now: "invalid" }).kind, "unparseable");
});

test("unit: section binding rejects invented quotes", () => {
  assert.equal(dose("1 mg/kg", { section: { text: "2 mg/kg" } }).kind, "unparseable");
  assert.equal(dose("1 mg/kg", { section: null }).kind, "unparseable");
});

const unsupported = ["2 mg/m²", "2 mg/m 2", "3 mg per square meter", "1 mg per animal", "1 mg/head",
  "1 mg per dog", "5 ppm in drinking water", "3 g/ton feed", "as directed", "2 mL/kg", "5 IU/kg",
  "4 mcg/kg", "-2 mg/kg", "1/2 mg/kg", "1,000 mg/kg", "1e3 mg/kg", "1 mg/kg/hour", "1 mg/kg/min",
  "1 mg/kg by continuous infusion", "2 mg/kg not to exceed 30 mg", "1 mg/kg in two divided doses",
  "1 mg/kg and 3 mg/lb", "5 mg/kg (9 mg/lb)", "2 mg/kg and 4 mg/kg", "1 to 2 mg/kg or as directed",
  "2 mg/kg, increase as needed", "0 mg/kg", "5 to 2 mg/kg", "1 mg/kg and 1 mL/kg", "1 mg/kg; cats 2 mg/kg"];

test("unit: unsupported/ambiguous labels fail closed", () => {
  for (const quote of [...unsupported, null, "", {}, 123]) {
    const result = parseLabelAmount(quote);
    assert.equal(result.kind, "unparseable", JSON.stringify(quote));
    assert.equal(typeof result.reason, "string");
    assert.equal(dose(quote).kind, "unparseable");
  }
});

test("property: dose is monotone in weight and kg/lb agree with exact conversion", () => {
  const next = random();
  for (let i = 0; i < 300; i++) {
    const weightKg = Number((.1 + next() * 100).toFixed(4));
    const p = { ...patient, weightKg };
    const first = dose("4.40924 mg/kg", { patient: p }).phases[0];
    const equivalent = dose("2 mg/lb", { patient: p }).phases[0];
    assert.equal(first.minMg, equivalent.minMg);
    const heavier = dose("4.40924 mg/kg", { patient: { ...p, weightKg: weightKg + 1 } }).phases[0];
    assert.ok(heavier.minMg >= first.minMg);
  }
});

test("property: unsupported text never produces a calculated number for seeded weights", () => {
  const next = random(99);
  for (let i = 0; i < 100; i++) {
    const result = dose(unsupported[i % unsupported.length], { patient: { ...patient, weightKg: next() * 100 } });
    assert.deepEqual(Object.keys(result).sort(), ["kind", "reason"]);
  }
});

test("unit: tablets use Specifications only, fewest whole tablets, scored halves and exact range", () => {
  const section = tabletSection("Each tablet contains 10, 25, or 50 milligrams (mg) active ingredient.");
  assert.deepEqual(suggestTablets({ section, targetMg: 47, minMg: 40, maxMg: 50 }),
    { strengthMg: 50, count: 1, deliveredMg: 50, differencePct: 6.4 });
  assert.deepEqual(suggestTablets({ section, targetMg: 47, maxMg: 49 }), { reason: "outside-tolerance" });
  assert.deepEqual(suggestTablets({ section, targetMg: 5, maxMg: 5 }), { reason: "below-smallest-strength" });
  assert.deepEqual(suggestTablets({ section: tabletSection("Each scored tablet contains 10 mg drug."), targetMg: 5, maxMg: 5 }),
    { strengthMg: 10, count: .5, deliveredMg: 5, differencePct: 0 });
  assert.deepEqual(suggestTablets({ section: tabletSection("Each unscored tablet contains 10 mg drug."), targetMg: 5, maxMg: 5 }), { reason: "below-smallest-strength" });
  assert.deepEqual(suggestTablets({ section: tabletSection("Each tablet contains 10 mg A and 20 mg B."), targetMg: 10, maxMg: 10 }), { reason: "no-strengths" });
  assert.deepEqual(suggestTablets({ section: tabletSection("Each milliliter contains 10 mg drug."), targetMg: 10, maxMg: 10 }), { reason: "no-strengths" });
  assert.deepEqual(suggestTablets({ section: { text: "(c) Amount. Give one 50 mg tablet." }, targetMg: 50, maxMg: 50 }), { reason: "no-strengths" });
  assert.equal(suggestTablets({ section: tabletSection("Each tablet contains 0.1 mg drug."), targetMg: .3, maxMg: .3 }).deliveredMg, .3);
});

test("unit: real tablet strengths come from carprofen, firocoxib, grapiprant and acepromazine", () => {
  for (const [cfr, strength] of [["520.304", 37.5], ["520.928", 57], ["520.1084", 60], ["520.23", 25]]) {
    const result = suggestTablets({ section: sectionOf(cfr), targetMg: strength, maxMg: strength });
    assert.equal(result.strengthMg, strength);
    assert.equal(result.count, 1);
  }
  assert.deepEqual(suggestTablets({ section: sectionOf("520.1367"), targetMg: 1, maxMg: 1 }), { reason: "no-strengths" });
});

test("property: tablet suggestions always stay within bounds with minimal count", () => {
  const next = random(12);
  const section = tabletSection("Each scored chewable tablet contains 5, 20, or 50 mg drug.");
  for (let i = 0; i < 400; i++) {
    const minMg = Math.round(next() * 1000) / 10;
    const maxMg = minMg + (1 + Math.round(next() * 100)) / 10;
    const result = suggestTablets({ section, targetMg: minMg, minMg, maxMg });
    const valid = [];
    for (const strengthMg of [5, 20, 50]) for (let halves = 1; halves <= 50; halves++) {
      const delivered = strengthMg * halves / 2;
      if (delivered >= minMg && delivered <= maxMg) valid.push(halves / 2);
    }
    if (!result.reason) {
      assert.ok(result.deliveredMg <= maxMg && result.deliveredMg >= minMg);
      assert.equal(result.count, Math.min(...valid));
      assert.ok([5, 20, 50].includes(result.strengthMg));
    } else assert.equal(valid.length, 0);
  }
});

test("unit: freshness configuration defaults to 30 and invalid overrides stop module load", () => {
  assert.equal(RX_WEIGHT_MAX_AGE_DAYS, 30);
  for (const [raw, expected] of [["", 30], ["7", 7], ["0", 0], ["-1", null], ["NaN", null], ["Infinity", null], [" ", null]]) {
    const proc = spawnSync(process.execPath, ["--input-type=module", "-e", "import { RX_WEIGHT_MAX_AGE_DAYS as d } from './lib/rx/dose.js'; console.log(d)"],
      { cwd: new URL("..", import.meta.url), env: { ...process.env, RX_WEIGHT_MAX_AGE_DAYS: raw }, encoding: "utf8" });
    if (expected === null) { assert.notEqual(proc.status, 0); assert.match(proc.stderr, /RX_WEIGHT_MAX_AGE_DAYS/); }
    else { assert.equal(proc.status, 0, proc.stderr); assert.equal(Number(proc.stdout.trim()), expected); }
  }
});

test("unit: model patient schema never accepts a recorded date", () => {
  assert.equal(Object.hasOwn(patientFields, "weightRecordedAt"), false);
});

test("integration: store timestamps every explicit weight and strips forged dates before idempotency", async (t) => {
  const temp = await createTempStore(); t.after(() => temp.close());
  const p = await temp.store.upsertPatient({ name: "Synthetic Dose", species: "dog", weightKg: 10, weightRecordedAt: "1900-01-01" }, { requestId: "new-weight" });
  assert.equal(p.weightRecordedAt, p.createdAt);
  const replay = await temp.store.upsertPatient({ name: "Synthetic Dose", species: "dog", weightKg: 10, weightRecordedAt: "2099-01-01" }, { requestId: "new-weight" });
  assert.equal(replay.weightRecordedAt, p.weightRecordedAt);
  const changed = await temp.store.upsertPatient({ id: p.id, weightKg: 12, weightRecordedAt: "1900-01-01" });
  assert.equal(changed.weightRecordedAt, changed.updatedAt);
  const same = await temp.store.upsertPatient({ id: p.id, weightKg: 12, weightRecordedAt: "2099-01-01" });
  assert.equal(same.weightRecordedAt, same.updatedAt);
  assert.ok(Date.parse(same.weightRecordedAt) >= Date.parse(changed.weightRecordedAt));
  const unrelated = await temp.store.upsertPatient({ id: p.id, breed: "synthetic", weightRecordedAt: null });
  assert.equal(unrelated.weightRecordedAt, same.weightRecordedAt);
  const cleared = await temp.store.upsertPatient({ id: p.id, weightKg: null });
  assert.equal(cleared.weightRecordedAt, null);
  const noWeight = await temp.store.upsertPatient({ name: "Synthetic No Weight", species: "cat", weightRecordedAt: "2099-01-01" });
  assert.equal(noWeight.weightRecordedAt, null);
});

test("integration: legacy records receive a server timestamp on same-value re-weigh", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-0001", name: "Synthetic Legacy", species: "cat", weightKg: 4 }] });
  t.after(() => temp.close());
  const original = await temp.store.findPatient({ id: "p-0001" });
  assert.equal(original.weightRecordedAt ?? null, null);
  const same = await temp.store.upsertPatient({ id: original.id, weightKg: 4, weightRecordedAt: now.toISOString() });
  assert.equal(same.weightRecordedAt, same.updatedAt);
  assert.equal(dose("1 mg/kg", { patient: same, now: same.updatedAt }).kind, "calculated");
  const changed = await temp.store.upsertPatient({ id: original.id, weightKg: 4.1 });
  assert.equal(changed.weightRecordedAt, changed.updatedAt);
});

test("end-to-end: HTTP structured intake ignores forged weight date and real saved weight feeds calculation", async (t) => {
  const app = await startTestApp(); t.after(() => app.close());
  const post = (route, body) => app.fetch(route, { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify({ sessionId: app.sessionId, ...body }) });
  const response = await post("/api/upload", { filename: "synthetic.json", content: JSON.stringify([{ name: "Synthetic Dose E2E", species: "dog", weightKg: 30, weightRecordedAt: "1900-01-01" }]) });
  assert.equal(response.status, 200);
  const events = (await response.text()).trim().split("\n").map(JSON.parse);
  const preview = events.find((e) => e.type === "preview");
  assert.equal(preview.created, 1); assert.deepEqual(preview.rejected, []);
  const confirmed = await post("/api/upload/confirm", { pendingId: preview.pendingId });
  assert.equal(confirmed.status, 200); await confirmed.text();
  const [saved] = await app.store.listPatients();
  assert.equal(saved.weightRecordedAt, saved.createdAt);
  const section = sectionOf("520.304");
  const quote = fixtures.find((f) => f.cfr === section.cfr).labelAmountQuote;
  const result = calculateDose({ section, labelAmountQuote: quote, patient: saved, now: saved.updatedAt });
  assert.equal(result.phases[0].minMg, 132.3);
  assert.equal(app.sessions.length, 0);
});

test("unit: decimal precision, negated directions and ambiguous schedules are refused", () => {
  for (const quote of ["0.10000000000000001 mg/kg", "9007199254740993 mg/kg", "Do not administer 2 mg/kg.",
    "1 mg/kg or double the dose", "1 mg/kg; give 1 g/kg", "1 mg/kg every hour as an infusion"]) {
    assert.equal(parseLabelAmount(quote).kind, "unparseable", quote);
  }
});

test("unit: half-scored tablets are supported and scoring is scoped to the formulation", () => {
  const section = sectionOf("520.540c");
  assert.equal(suggestTablets({ section, targetMg: .125, maxMg: .125 })?.count, .5);
  const mixed = tabletSection("(1) Each scored tablet contains 10 mg drug.\n(2) Each unscored tablet contains 25 mg drug.");
  assert.deepEqual(suggestTablets({ section: mixed, targetMg: 12.5, maxMg: 12.5 }), { reason: "outside-tolerance" });
  const ordinary = tabletSection("Each tablet contains 10 mg drug. Tablets are scored.");
  assert.equal(suggestTablets({ section: ordinary, targetMg: 5, maxMg: 5 })?.count, .5);
});

test("unit: day-1/thereafter and named loading phases preserve their own frequencies", () => {
  for (const quote of ["0.2 mg/kg on day 1; thereafter 0.1 mg/kg once daily.",
    "Loading dose: 0.2 mg/kg once daily, followed by maintenance dose: 0.1 mg/kg twice daily."]) {
    const result = parseLabelAmount(quote);
    assert.equal(result.kind, "per-weight");
    assert.deepEqual(result.phases.map((p) => p.label), ["loading", "maintenance"]);
    assert.doesNotMatch(result.phases[0].frequencyText, /thereafter|maintenance/);
    assert.match(result.phases[1].frequencyText, /daily/);
  }
});

test("integration: uploaded CSV timestamp is stripped before preview, and preview data is stripped again on store write", async (t) => {
  const { parseUpload, planIntake, commitIntake } = await import("../lib/intake.js");
  const temp = await createTempStore(); t.after(() => temp.close());
  const parsed = parseUpload("synthetic.csv", "name,species,weightKg,weightRecordedAt\nSynthetic CSV,cat,4,2099-01-01\n");
  const plan = await planIntake(temp.store, parsed.records);
  assert.deepEqual(plan.rejected, []);
  assert.equal(Object.hasOwn(plan.items[0].record, "weightRecordedAt"), false);
  plan.items[0].record.weightRecordedAt = "2099-01-01";
  const summary = await commitIntake(temp.store, plan);
  assert.equal(summary.created, 1);
  const saved = await temp.store.findPatient({ id: summary.patients[0].id });
  assert.equal(saved.weightRecordedAt, saved.createdAt);
});

test("integration: control-character keys cannot smuggle a server-owned weight date", async (t) => {
  const temp = await createTempStore(); t.after(() => temp.close());
  const p = await temp.store.upsertPatient({ name: "Synthetic Control Key", species: "cat", weightKg: 4 });
  const updated = await temp.store.upsertPatient({ id: p.id, ["weightRecorded\u0000At"]: "2099-01-01" });
  assert.equal(updated.weightRecordedAt, p.weightRecordedAt);
});

test("unit: invalid calendar timestamps and unsafe results are refused", () => {
  assert.equal(dose("1 mg/kg", { patient: { ...patient, weightRecordedAt: "2026-11-31T12:00:00Z" } }).kind, "unparseable");
  assert.equal(dose("1 mg/kg", { patient: { ...patient, weightKg: Number.MAX_VALUE } }).kind, "unparseable");
});
