import test from "node:test";
import assert from "node:assert/strict";
import { diffCatalogs } from "../lib/rx/catalogDiff.js";

const drug = { cfr: "21 CFR 520.1", name: "Example", route: "oral", species: ["dog"], prescriptionOnly: true, text: "Amount. 1 mg daily.", status: "approved" };
const cat = (...drugs) => ({ drugs });
test("unit: unchanged catalogs have empty change sets and zero removals", () => {
  const diff = diffCatalogs(cat(drug), cat({ ...drug }));
  for (const key of ["added", "removed", "withdrawn", "changed"]) assert.deepEqual(diff[key], []);
  assert.equal(diff.removalPercentage, 0);
});
test("unit: exact additions, removals, withdrawals and field changes", () => {
  const removed = { ...drug, cfr: "21 CFR 520.2" };
  const added = { ...drug, cfr: "21 CFR 520.3" };
  const next = { ...drug, name: "Renamed", route: "topical", species: ["dog", "cat"], prescriptionOnly: false, text: "Amount. 2 mg daily.", status: "withdrawn" };
  const diff = diffCatalogs(cat(drug, removed), cat(next, added));
  assert.deepEqual(diff.added, [added.cfr]);
  assert.deepEqual(diff.removed, [removed.cfr]);
  assert.deepEqual(diff.withdrawn, [drug.cfr]);
  assert.deepEqual(diff.changed, [{ cfr: drug.cfr, fields: {
    name: { old: drug.name, new: next.name }, route: { old: drug.route, new: next.route },
    species: { old: drug.species, new: next.species }, prescriptionOnly: { old: true, new: false },
    text: { old: drug.text, new: next.text },
  } }]);
  assert.deepEqual(diff.totals, { old: 2, new: 2, added: 1, removed: 1, withdrawn: 1, changed: 1 });
  assert.equal(diff.removalPercentage, 50);
  assert.equal(diffCatalogs(cat(), cat(added)).removalPercentage, 0);
});
test("unit: text excerpts include the changed amount beyond a long common prefix", () => {
  const prefix = "Specifications. ".repeat(100);
  const diff = diffCatalogs(cat({ ...drug, text: prefix + "Amount. 1 mg." }), cat({ ...drug, text: prefix + "Amount. 2 mg." }));
  assert.match(diff.changed[0].fields.text.old, /1 mg/);
  assert.match(diff.changed[0].fields.text.new, /2 mg/);
  assert.ok(diff.changed[0].fields.text.old.length < 400);
});
