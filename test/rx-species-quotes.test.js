import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDrugCatalog } from "../lib/rx/drugCatalog.js";
import { validateRecommendation } from "../lib/rx/recommendation.js";
import { createRxAgent } from "../lib/rxAgent.js";
import { createApp } from "../server.js";
import { createTempStore, browserFetch, issueSession } from "./helpers/app.js";
import { serve } from "./helpers/audit-history.js";

const catalog = createDrugCatalog();
const firocoxib = catalog.get("21 CFR 520.928");
const carprofen = catalog.get("21 CFR 520.304");
const dogAmount = "5 mg/kg (2.27 mg/lb) body weight. Administer once daily as needed for osteoarthritis and for 3 days as needed for postoperative pain and inflammation associated with soft-tissue and orthopedic surgery. Administer approximately 2 hours before soft tissue or orthopedic surgery.";
const horseAmount = "Administer one 57-mg tablet to horses weighing 800 to 1,300 lb once daily for up to 14 days.";
const carprofenAmount = "2 mg per pound (/lb) of body weight once daily or 1 mg/lb twice daily. For the control of postoperative pain, administer approximately 2 hours before the procedure.";
const indication = "For the control of pain and inflammation associated with osteoarthritis; and for the control of postoperative pain and inflammation associated with soft-tissue and orthopedic surgery.";
function response(section = firocoxib, amount = dogAmount, indications = indication) {
  return { catalogAsOf: catalog.asOf, species: "dog", noApprovedOption: false, noApprovedOptionReason: null,
    options: [{ cfr: section.cfr, name: section.name, route: section.route, rxOnly: section.prescriptionOnly,
      species: ["dog"], labelAmountQuote: amount, indicationsQuote: indications, cautions: [] }], questions: [], rejectedCount: 0 };
}
const validate = (value, reference = catalog) => validateRecommendation(value, { catalog: reference, species: "dog" });
const parse = async (value) => (await import("../lib/rx/conditions.js")).speciesSubsections(typeof value === "string" ? { text: value } : value);

test("unit regression: horse firocoxib Amount is rejected for a dog", () => {
  const result = validate(response(firocoxib, horseAmount));
  assert.equal(result.recommendation.options.length, 0);
  assert.equal(result.rejected[0].reason, "labelAmountQuote is not a complete Amount sentence for dog");
});

test("unit: complete dog Amount and each complete sentence are accepted", () => {
  for (const amount of [dogAmount, "5 mg/kg (2.27 mg/lb) body weight.",
    "Administer approximately 2 hours before soft tissue or orthopedic surgery.", dogAmount.replaceAll(" ", "\n ")]) {
    assert.equal(validate(response(firocoxib, amount)).recommendation.options.length, 1, amount);
  }
});

for (const amount of ["2", "once daily", "2 mg per pound", "27 mg/lb) body weight.", "Administer once daily", "5 mg/kg (2."]) {
  test(`unit regression: incomplete Amount ${JSON.stringify(amount)} is rejected`, () => {
    const section = ["2", "once daily", "2 mg per pound"].includes(amount) ? carprofen : firocoxib;
    const result = validate(response(section, amount, section === carprofen ? "For the relief of pain" : indication));
    assert.equal(result.recommendation.options.length, 0);
  });
}

test("unit: complete multi-sentence carprofen Amount is accepted", () => {
  assert.equal(validate(response(carprofen, carprofenAmount, "For the relief of pain")).recommendation.options.length, 1);
});

test("unit: another species' indications and label cautions are rejected", () => {
  const wrongIndication = validate(response(firocoxib, dogAmount, "For the control of pain and inflammation associated with osteoarthritis."));
  assert.equal(wrongIndication.recommendation.options.length, 0);
  assert.equal(wrongIndication.rejected[0].reason, "indicationsQuote is not from the dog subsection");
  const value = response();
  value.options[0].cautions = [{ text: "Do not use in horses intended for human consumption.", source: "label" }];
  assert.equal(validate(value).recommendation.options.length, 0);
  value.options[0].cautions[0] = { text: "Federal law restricts this drug to use by or on the order of a licensed veterinarian.", source: "label" };
  assert.equal(validate(value).recommendation.options.length, 1);
});

test("unit: single-species heading extracts Amount, Indications and Limitations", async () => {
  const result = await parse(carprofen.text);
  assert.equal(result.ok, true);
  assert.deepEqual([...result.bySpecies.keys()], ["dog"]);
  assert.equal(result.bySpecies.get("dog").amount, carprofenAmount);
  assert.match(result.bySpecies.get("dog").indications, /^For the relief/);
  assert.match(result.bySpecies.get("dog").limitations, /^Federal Law/);
});

test("unit: shared paragraph maps to both canonical species with hyphen/Roman headings", async () => {
  const result = await parse("Conditions of use-(i) Dogs and cats-(1) Amount. Give 1.5 mg. Repeat tomorrow.\n(2) Indications for use. Pain.\n(3) Limitations. Use with care.\n(ii) Foals-[Reserved]");
  assert.equal(result.ok, true);
  assert.deepEqual([...result.bySpecies.keys()], ["dog", "cat"]);
  assert.equal(result.bySpecies.get("dog").amount, "Give 1.5 mg. Repeat tomorrow.");
  assert.deepEqual(result.bySpecies.get("dog"), result.bySpecies.get("cat"));
  assert.doesNotMatch(result.bySpecies.get("dog").text, /Foals/);
});

test("unit: puppies and foals normalize to dog and horse without leaking subsections", async () => {
  const result = await parse("Conditions of use—(1) Puppies—(i) Amount. Give 1 mg.\n(ii) Indications. Pain.\n(iii) Limitations. Dog caution.\n(2) Foals—(i) Amount. Give 5 mg.\n(ii) Indications. Fever.\n(iii) Limitations. Horse caution.");
  assert.equal(result.ok, true);
  assert.equal(result.bySpecies.get("dog").amount, "Give 1 mg.");
  assert.equal(result.bySpecies.get("horse").amount, "Give 5 mg.");
  assert.doesNotMatch(result.bySpecies.get("dog").text, /Horse caution/);
});

test("unit: unparseable or ambiguous species structures fail closed", async () => {
  for (const text of ["Amount. Give dogs 2 mg. Indications. Pain.",
    "Conditions of use—(1) Amount. Give 2 mg to dogs. (2) Indications. Pain.",
    "Conditions of use in dogs—[Reserved]",
    "Conditions of use—(1) Dogs—(i) Amount. Give 1 mg. (ii) Indications. Pain. (2) Dogs—(i) Amount. Give 5 mg. (ii) Indications. Fever.",
    "Conditions of use in dogs and cats—(1) Amount—(i) Dogs. Give 1 mg. (ii) Cats. Give 5 mg. (2) Indications. Pain."]) {
    assert.deepEqual(await parse(text), { ok: false, reason: "species subsection not found" }, text);
  }
});

test("unit: species divisions nested inside a shared Amount are never treated as shared doses", async () => {
  for (const names of [["Dogs", "Cats"], ["Puppies", "Kittens"], ["Foals", "Calves"]]) {
    const text = `Conditions of use in ${names.join(" and ")}—(1) Amount. (i) ${names[0]}. Give 1 mg. (ii) ${names[1]}. Give 5 mg. (2) Indications. Pain. (3) Limitations. Use with care.`;
    assert.deepEqual(await parse(text), { ok: false, reason: "species subsection not found" });
  }
});

test("unit: lettered section boundaries exclude later text and support a final z paragraph", async () => {
  const clauses = "Conditions of use in dogs—(1) Amount. Give 1 mg.\n(2) Indications. Pain.\n(3) Limitations. Use with care.";
  const bounded = await parse(`(c) ${clauses}\n(d) Other provisions. Unrelated caution.`);
  assert.equal(bounded.ok, true);
  assert.doesNotMatch(bounded.bySpecies.get("dog").text, /Unrelated caution/);
  assert.equal((await parse(`(z) ${clauses}`)).ok, true);
});

function sessionFactory(value) {
  return async () => {
    let listener;
    return { subscribe(fn) { listener = fn; return () => {}; }, async prompt() {
      listener({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: JSON.stringify(value) } });
    }, dispose() {} };
  };
}
const patient = { id: "p-0001", name: "Synthetic Dog", species: "dog", owner: { name: "Synthetic Owner" } };
const visit = { id: "v-0001", patientId: patient.id, status: "checked-in", medications: [] };

test("integration: real consultation logs species rejection and withholds the horse dose", async (t) => {
  const temp = await createTempStore({ patients: [patient], visits: [visit] });
  t.after(() => temp.close());
  const agent = createRxAgent({ store: temp.store, catalog, sessionFactory: sessionFactory(response(firocoxib, horseAmount)) });
  const outcome = await agent.consult({ patientId: patient.id, question: "Pain?", initiator: { type: "anonymous" } });
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.recommendation.options, []);
  assert.doesNotMatch(outcome.answer, /57-mg|horses weighing/);
  const validation = JSON.parse((await temp.store.listAgentMessages()).find(row => row.kind === "validation").content);
  assert.equal(validation.rejected[0].reason, "labelAmountQuote is not a complete Amount sentence for dog");
});

test("end-to-end: Ask Rx returns 422 for an unparseable label through real validation", async (t) => {
  const temp = await createTempStore({ patients: [patient], visits: [visit] });
  const unknown = { ...firocoxib, text: "Amount. Give 1 mg. Indications. Pain." };
  const reference = createDrugCatalog({ catalog: { asOf: catalog.asOf, drugs: [unknown] } });
  const rxAgent = createRxAgent({ store: temp.store, catalog: reference, sessionFactory: sessionFactory(response(unknown, "Give 1 mg.", "Pain.")) });
  const running = await serve(createApp({ dataStore: temp.store, env: {}, rxAgent,
    rxEnablement: { status: async () => ({ enabled: true }) } }));
  t.after(async () => { await running.close(); await temp.close(); });
  const fetch = browserFetch(running.base);
  const sessionId = await issueSession({ fetch });
  const result = await fetch(`/api/visits/${visit.id}/rx-consultations`, { method: "POST", headers: {
    "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify({ sessionId, question: "Pain?" }) });
  assert.equal(result.status, 422);
  assert.doesNotMatch(await result.text(), /Give 1 mg/);
  const rows = await temp.store.listAgentMessages();
  const validations = rows.filter(row => row.kind === "validation").map(row => JSON.parse(row.content));
  assert.equal(validations.length, 2);
  assert.ok(validations.every(value => value.rejected[0].reason === "species subsection not found"));
});

test("coverage probe: report real catalog species subsection coverage", async (t) => {
  const { drugs } = JSON.parse(readFileSync(new URL("../agent-home/rx/fda-approved-drugs.json", import.meta.url)));
  let parsed = 0;
  for (const section of drugs) if ((await parse(section)).ok) parsed++;
  t.diagnostic(`Species subsections: ${parsed}/${drugs.length} (${(100 * parsed / drugs.length).toFixed(2)}%); gating overall/dog/cat coverage is checked in rx-conditions-coverage.test.js`);
});
