import { test } from "node:test";
import assert from "node:assert/strict";

import { applyOfficeCharge, totalOf, OFFICE_CHARGE_RATE } from "../lib/billing.js";
import { visitFields } from "../lib/schema.js";
import { z } from "zod";
import { createTempStore } from "./helpers/app.js";

const officeLines = (costs) => costs.filter((c) => c.type === "office-charge");

test("default rate is 10%", () => {
  assert.equal(OFFICE_CHARGE_RATE, 0.1);
});

test("adds 10% of vet fee only, not other items (story example: $400 + $150 → $590)", () => {
  const costs = applyOfficeCharge([
    { item: "Dr. Smith - professional fee", amount: 400, type: "vet-fee" },
    { item: "Mirtazapine", amount: 150, type: "medication" },
  ]);
  assert.deepEqual(officeLines(costs), [
    { item: "Office charge (10% of veterinarian fee)", amount: 40, type: "office-charge", taxable: false },
  ]);
  assert.equal(totalOf(costs), 590);
});

test("sums multiple vet-fee lines", () => {
  const costs = applyOfficeCharge([
    { item: "Exam", amount: 75, type: "vet-fee" },
    { item: "Surgery fee", amount: 300, type: "vet-fee" },
  ]);
  assert.equal(officeLines(costs)[0].amount, 37.5);
});

test("rounds half-up to the cent", () => {
  assert.equal(officeLines(applyOfficeCharge([{ item: "Fee", amount: 40.05, type: "vet-fee" }]))[0].amount, 4.01);
  assert.equal(officeLines(applyOfficeCharge([{ item: "Fee", amount: 40.04, type: "vet-fee" }]))[0].amount, 4);
  assert.equal(officeLines(applyOfficeCharge([{ item: "Fee", amount: 33.33, type: "vet-fee" }]))[0].amount, 3.33);
});

test("no office charge without a vet fee, or when vet fee is $0", () => {
  assert.equal(officeLines(applyOfficeCharge([{ item: "Vaccine", amount: 30, type: "medication" }])).length, 0);
  assert.equal(officeLines(applyOfficeCharge([{ item: "Fee", amount: 0, type: "vet-fee" }])).length, 0);
  assert.deepEqual(applyOfficeCharge([]), []);
});

test("caller-supplied office-charge lines are replaced, never duplicated", () => {
  const costs = applyOfficeCharge([
    { item: "Fee", amount: 200, type: "vet-fee" },
    { item: "Office charge", amount: 999, type: "office-charge" },
    { item: "Office charge again", amount: 1, type: "office-charge" },
  ]);
  assert.equal(officeLines(costs).length, 1);
  assert.equal(officeLines(costs)[0].amount, 20);
  assert.equal(totalOf(costs), 220);
});

test("legacy uncategorized lines get no office charge (never guessed from name)", () => {
  const costs = applyOfficeCharge([
    { item: "Dolly Parton - professional fee", amount: 400 },
    { item: "Mirtazapine medication", amount: 150 },
  ]);
  assert.equal(officeLines(costs).length, 0);
  assert.equal(totalOf(costs), 550);
});

test("honours a custom rate", () => {
  const costs = applyOfficeCharge([{ item: "Fee", amount: 100, type: "vet-fee" }], 0.15);
  assert.deepEqual(officeLines(costs)[0], {
    item: "Office charge (15% of veterinarian fee)",
    amount: 15,
    type: "office-charge",
    taxable: false,
  });
});

test("schema: every cost line needs a known type", () => {
  const Visit = z.object(visitFields);
  assert.equal(Visit.safeParse({ costs: [{ item: "Fee", amount: 1, type: "vet-fee" }] }).success, true);
  assert.equal(Visit.safeParse({ costs: [{ item: "Fee", amount: 1 }] }).success, false);
  assert.equal(Visit.safeParse({ costs: [{ item: "Fee", amount: 1, type: "discount" }] }).success, false);
});

test("#28: totalCost is summed in cents, without floating-point drift", () => {
  const costs = applyOfficeCharge([
    { item: "A", amount: 19.99, type: "medication" },
    { item: "B", amount: 4.99, type: "medication" },
    { item: "C", amount: 0.1, type: "other" },
    { item: "D", amount: 0.2, type: "other" },
  ]);
  assert.equal(totalOf(costs), 25.28);
});

test("store: add, update, remove office charge as the vet fee changes; no backfill", async (t) => {
  const legacyVisit = {
    id: "v-0001",
    patientId: "p-0002",
    status: "in-treatment",
    costs: [{ item: "Old professional fee", amount: 400 }],
    totalCost: 400,
  };
  const temp = await createTempStore({ visits: [legacyVisit] });
  t.after(() => temp.close());
  const ctx = { source: "ui" };

  // Add
  let v = await temp.store.upsertVisit(
    {
      patientId: "p-0001",
      costs: [
        { item: "Fee", amount: 400, type: "vet-fee" },
        { item: "Med", amount: 150, type: "medication" },
      ],
    },
    ctx,
  );
  assert.equal(officeLines(v.costs)[0].amount, 40);
  assert.equal(v.totalCost, 590);

  // Update when the vet fee changes (resending the returned list, office line included)
  v = await temp.store.upsertVisit(
    { id: v.id, costs: v.costs.map((c) => (c.type === "vet-fee" ? { ...c, amount: 500 } : c)) },
    ctx,
  );
  assert.equal(officeLines(v.costs).length, 1);
  assert.equal(officeLines(v.costs)[0].amount, 50);
  assert.equal(v.totalCost, 700);

  // Remove when the vet fee is removed
  v = await temp.store.upsertVisit({ id: v.id, costs: v.costs.filter((c) => c.type === "medication") }, ctx);
  assert.equal(officeLines(v.costs).length, 0);
  assert.equal(v.totalCost, 150);

  // A pre-#27 bill is not backfilled by edits that don't touch costs
  const closed = await temp.store.upsertVisit({ id: "v-0001", status: "closed" }, ctx);
  assert.deepEqual(closed.costs, [{ item: "Old professional fee", amount: 400 }]);
  assert.equal(closed.totalCost, 400);
});

test("amounts must be whole cents; 50-line cap excludes the office charge", () => {
  const Visit = z.object(visitFields);
  assert.equal(Visit.safeParse({ costs: [{ item: "A", amount: 1.005, type: "medication" }] }).success, false);
  assert.equal(Visit.safeParse({ costs: [{ item: "A", amount: 19.99, type: "medication" }] }).success, true);
  assert.equal(Visit.safeParse({ costs: [{ item: "A", amount: 0.07, type: "medication" }] }).success, true);
  const fifty = [{ item: "Fee", amount: 10, type: "vet-fee" }, ...Array.from({ length: 49 }, (_, i) => ({ item: `L${i}`, amount: 10, type: "procedure" }))];
  const saved = applyOfficeCharge(fifty);
  assert.equal(saved.length, 51);
  assert.equal(Visit.safeParse({ costs: saved }).success, true, "a full saved bill can be resent unchanged");
  assert.equal(Visit.safeParse({ costs: [...fifty, { item: "extra", amount: 1, type: "other" }] }).success, false);
});

test("store refuses fractional-cent amounts and over-long bills on every path", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  await assert.rejects(
    temp.store.upsertVisit({ patientId: "p-0001", costs: [{ item: "A", amount: 1.005, type: "medication" }] }, { source: "ui" }),
    /whole cents/,
  );
  const tooMany = Array.from({ length: 51 }, (_, i) => ({ item: `L${i}`, amount: 1, type: "procedure" }));
  await assert.rejects(temp.store.upsertVisit({ patientId: "p-0001", costs: tooMany }, { source: "ui" }), /at most 50/);
});

test("agent tool directs all bill amounts to the local editor before any proposal reaches staff", async () => {
  const { createVetTools } = await import("../lib/tools.js");
  let proposals = 0;
  const tools = createVetTools({}, async () => { proposals += 1; return { approved: false }; }, "chat");
  const upsert = tools.find((tool) => tool.name === "upsert_visit");
  for (const amount of [1.005, 400]) {
    const res = await upsert.execute("call-1", { patientId: "p-0001", costs: [{ item: "A", amount, type: "medication" }] });
    assert.match(res.content[0].text, /local proposal card/);
    assert.ok(!res.content[0].text.includes(String(amount)));
  }
  assert.equal(proposals, 0);
});
