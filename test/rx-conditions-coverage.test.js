import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { speciesSubsections } from "../lib/rx/conditions.js";
import { createDrugCatalog } from "../lib/rx/drugCatalog.js";
import { validateRecommendation } from "../lib/rx/recommendation.js";
import { createApp } from "../server.js";
import { createRxAgent } from "../lib/rxAgent.js";
import { createTempStore, browserFetch, issueSession } from "./helpers/app.js";
import { serve } from "./helpers/audit-history.js";

const catalog = createDrugCatalog();
const drug = cfr => catalog.get(`21 CFR ${cfr}`);
for (const [shape, cfr, species, amountStart] of [
  ["inline CFR references in meloxicam", "522.1367", ["dog", "cat"], "Administer 0.09"],
  ["unique catalog species without a heading", "520.35", ["dog"], "Administer orally once a month"],
  ["Indications for use and amount", "520.763a", ["dog"], "Administer orally immediately"],
  ["Amount and indications for use", "520.1100", ["horse", "dog", "cat"], "(A) For equine"],
  ["Amounts and indications for use", "520.2044", ["horse"], "(i) 3 mg"],
  ["Amounts and indications", "522.2477", ["cattle"], "(A) An implant"],
  ["Roman species and uppercase clauses", "520.88b", ["dog", "cat"], "Administer orally 5"],
  ["broiler and replacement chickens", "520.154a", ["chicken", "turkey", "swine"], "100 mg"],
  ["grouped beef and dairy cattle", "522.1662", ["cattle"], "Administer 3 to 5"],
  ["species-prefixed free-text introduction", "520.38a", ["cattle", "sheep", "goat"], "4.54 mg"],
  ["explicit swine heading", "520.88c", ["swine"], "Administer 40 mg"],
  ["species named in a shared Indications clause", "520.1310", ["dog", "cat"], "1.25 mg"],
  ["species children inside Amount", "520.812", ["dog", "cat"], "Administer orally"],
  ["unlabeled species dose paragraphs", "522.163", ["dog"], "It is administered"],
  ["shared species declared in Limitations", "524.1580b", ["dog", "cat", "horse"], "Apply several times"],
  ["unlabeled shared dose", "520.222", ["dog", "cat"], "It is administered"],
  ["Dosage/indications combined clause", "520.622a", ["dog", "cat"], "(i) Three milligrams"],
]) {
  test(`unit real catalog: ${shape} (${cfr})`, () => {
    const result = speciesSubsections(drug(cfr));
    assert.equal(result.ok, true);
    for (const name of species) assert.ok(result.bySpecies.get(name)?.amount, `${cfr}: ${name} Amount missing`);
    assert.ok(result.bySpecies.get(species[0]).amount.startsWith(amountStart));
    if (/^Amounts? (?:and|for)|^Indications for use and/u.test(shape)) {
      assert.equal(result.bySpecies.get(species[0]).amount, result.bySpecies.get(species[0]).indications);
    }
  });
}

test("unit: nested Amount children never expose the other species' dose", () => {
  const result = speciesSubsections(drug("520.812"));
  assert.equal(result.ok, true);
  assert.match(result.bySpecies.get("dog").amount, /5 to 20 mg/u);
  assert.doesNotMatch(result.bySpecies.get("dog").amount, /5 mg\/kg/u);
  assert.match(result.bySpecies.get("cat").amount, /5 mg\/kg/u);
  assert.doesNotMatch(result.bySpecies.get("cat").amount, /5 to 20 mg/u);
});

test("unit: combined prose does not expose a dog-only heartworm dose for cats", () => {
  const result = speciesSubsections(drug("520.622a"));
  assert.equal(result.ok, true);
  assert.match(result.bySpecies.get("cat").amount, /Twenty-five to 50 milligrams/u);
  assert.doesNotMatch(result.bySpecies.get("cat").amount, /Three milligrams/u);
});

test("unit: inline semicolon species doses exclude the other species' amount", () => {
  const result = speciesSubsections(drug("522.1820"));
  assert.equal(result.ok, true);
  const amount = result.bySpecies.get("dog").amount;
  assert.match(amount, /dogs: 1.0 milligram/u);
  assert.doesNotMatch(amount, /25 milligrams|swine: 5|sheep: 2.5/u);
});

test("unit: label cautions remain verbatim and species scoped after prose filtering", () => {
  const value = meloxicamResponse();
  const reference = drug("522.1696c");
  const parsed = speciesSubsections(reference);
  assert.equal(parsed.ok, true);
  assert.doesNotMatch(parsed.bySpecies.get("dog").text, /Horses—3,000/u);
  value.options[0] = { ...value.options[0], cfr: reference.cfr, name: reference.name, route: reference.route,
    rxOnly: reference.prescriptionOnly, labelAmountQuote: "Dogs and cats—10,000 units per pound of body weight once daily.",
    indicationsQuote: "Treatment of infections", cautions: [{ source: "label", text: "Horses—3,000 units per pound of body weight once daily." }] };
  const result = validateRecommendation(value, { catalog, species: "dog" });
  assert.equal(result.recommendation.options.length, 0);
  assert.match(result.rejected[0].reason, /label caution/u);
});

test("unit: a caution cannot stitch noncontiguous species-filtered passages", () => {
  const reference = drug("522.1696c");
  const section = { ...reference, text: reference.text.replace(/Limitations\.[\s\S]*/u,
    "Limitations. Dogs need care. Cats need observation. Dogs need monitoring.") };
  const fixture = createDrugCatalog({ catalog: { asOf: catalog.asOf, drugs: [section] } });
  const value = meloxicamResponse();
  value.options[0] = { ...value.options[0], cfr: reference.cfr, name: reference.name, route: reference.route,
    rxOnly: reference.prescriptionOnly, labelAmountQuote: "Dogs and cats—10,000 units per pound of body weight once daily.",
    indicationsQuote: "Treatment of infections", cautions: [{ source: "label", text: "Dogs need care. Dogs need monitoring." }] };
  const result = validateRecommendation(value, { catalog: fixture, species: "dog" });
  assert.equal(result.recommendation.options.length, 0);
  assert.match(result.rejected[0].reason, /label caution/u);
});

test("unit: a malformed species block does not discard a valid sibling", () => {
  const original = drug("522.1367");
  const broken = { ...original, text: original.text.replace(/\(2\) Cats—[\s\S]*/u, "(2) Cats—[Reserved]") };
  const result = speciesSubsections(broken);
  assert.equal(result.ok, true);
  assert.ok(result.bySpecies.get("dog").amount.includes("§ 520.1367(c)"));
  assert.equal(result.bySpecies.has("cat"), false);
});

test("unit: inline paragraph references and incidental species words stay inside their clause", () => {
  const section = { species: ["dog"], text: "(c) Conditions of use in dogs—(1) Amount. Give 1 mg as in paragraph (a)(2) of this section and § 520.1367(c).\n(2) Indications for use. Pain in dogs; do not use for cats.\n(3) Limitations. Follow paragraph (c) of this section." };
  const parsed = speciesSubsections(section);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.bySpecies.get("dog").amount, "Give 1 mg as in paragraph (a)(2) of this section and § 520.1367(c).");
  assert.deepEqual([...parsed.bySpecies.keys()], ["dog"]);
});

function meloxicamResponse() {
  return { catalogAsOf: catalog.asOf, species: "dog", noApprovedOption: false, noApprovedOptionReason: null,
    options: [{ cfr: "21 CFR 522.1367", name: drug("522.1367").name, route: drug("522.1367").route,
      rxOnly: true, species: ["dog"],
      labelAmountQuote: "Administer 0.09 mg per pound (mg/lb) body weight (0.2 mg per kilogram (mg/kg)) by intravenous or subcutaneous injection on the first day of treatment.",
      indicationsQuote: "For the control of pain and inflammation associated with osteoarthritis.", cautions: [] }], questions: [], rejectedCount: 0 };
}

test("integration: real catalog meloxicam validates dog Amount and rejects the cat Amount", () => {
  const value = meloxicamResponse();
  const good = validateRecommendation(value, { catalog, species: "dog" });
  assert.equal(good.recommendation?.options.length, 1);
  value.options[0].labelAmountQuote = "Administer 0.14 mg/lb (0.3 mg/kg) body weight as a single, one-time subcutaneous injection.";
  const bad = validateRecommendation(value, { catalog, species: "dog" });
  assert.equal(bad.recommendation?.options.length, 0);
  assert.match(bad.rejected[0].reason, /not a complete Amount sentence for dog/u);
});

test("end-to-end: Ask Rx returns a verified meloxicam option through real storage and HTTP", async (t) => {
  const patient = { id: "p-0001", name: "Synthetic Dog", species: "dog", owner: { name: "Synthetic Owner" } };
  const visit = { id: "v-0001", patientId: patient.id, status: "checked-in", medications: [] };
  const temp = await createTempStore({ patients: [patient], visits: [visit] });
  const rxAgent = createRxAgent({ store: temp.store, catalog, sessionFactory: async () => {
    let listener;
    return { subscribe(fn) { listener = fn; return () => {}; }, async prompt() {
      listener({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: JSON.stringify(meloxicamResponse()) } });
    }, dispose() {} };
  } });
  const running = await serve(createApp({ dataStore: temp.store, env: {}, rxAgent,
    // The clinic gate (#49) is covered elsewhere; this test exercises #71 validation end to end.
    rxEnablement: { status: async () => ({ enabled: true }) } }));
  t.after(async () => { await running.close(); await temp.close(); });
  const fetch = browserFetch(running.base);
  const sessionId = await issueSession({ fetch });
  const result = await fetch(`/api/visits/${visit.id}/rx-consultations`, { method: "POST", headers: {
    "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify({ sessionId, question: "Osteoarthritis options?" }) });
  assert.equal(result.status, 200);
  const body = await result.json();
  assert.equal(body.recommendation.options.length, 1);
  assert.equal(body.recommendation.options[0].cfr, "21 CFR 522.1367");
  assert.equal((await temp.store.verifyAgentMessages()).ok, true);
});

test("coverage gate: dog and cat >=95%, overall >=85% on the real catalog", (t) => {
  const { drugs } = JSON.parse(readFileSync(new URL("../agent-home/rx/fda-approved-drugs.json", import.meta.url)));
  const counts = { all: { total: drugs.length, parsed: 0 }, dog: { total: 0, parsed: 0 }, cat: { total: 0, parsed: 0 } };
  for (const section of drugs) {
    const result = speciesSubsections(section);
    if (result.ok && [...result.bySpecies.values()].some(value => value.amount)) counts.all.parsed++;
    for (const name of ["dog", "cat"]) if (section.species.includes(name)) {
      counts[name].total++;
      if (result.ok && result.bySpecies.get(name)?.amount) counts[name].parsed++;
    }
  }
  t.diagnostic(JSON.stringify(counts));
  for (const [name, floor] of [["all", 0.85], ["dog", 0.95], ["cat", 0.95]]) {
    assert.ok(counts[name].parsed / counts[name].total >= floor, `${name}: ${counts[name].parsed}/${counts[name].total}, minimum ${floor * 100}%`);
  }
});
