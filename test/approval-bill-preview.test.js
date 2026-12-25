import test from "node:test";
import assert from "node:assert/strict";
import { buildDiff, createApprovalGate } from "../lib/approvalGate.js";
import { applyOfficeCharge, totalOf } from "../lib/billing.js";
import { createTempStore } from "./helpers/app.js";

const vet = { item: "Veterinarian", type: "vet-fee", amount: 400 };
const medication = { item: "Medication", type: "medication", amount: 150 };
const suppliedOffice = { item: "Agent office", type: "office-charge", amount: 999 };
const old = { costs: applyOfficeCharge([vet, medication]), totalCost: 590 };
const cases = [
  { name: "add", costs: [vet, medication], total: 590 },
  { name: "change vet fee", existing: old, costs: [{ ...vet, amount: 200 }, medication], total: 370 },
  { name: "remove vet fee", existing: old, costs: [medication], total: 150 },
  { name: "replace agent office", costs: [vet, medication, suppliedOffice], total: 590,
    note: "agent-supplied office charge replaced" },
  { name: "legacy untyped", costs: [{ item: "Legacy", amount: 400 }], total: 400,
    note: "no office charge: lines not categorized" },
  { name: "mixed typed and untyped", costs: [vet, { item: "Legacy", amount: 150 }], total: 550,
    note: "no office charge: lines not categorized" },
  { name: "empty bill", existing: old, costs: [], total: 0 },
  { name: "zero fee", costs: [{ ...vet, amount: 0 }], total: 0 },
  { name: "negative fee", costs: [{ ...vet, amount: -10 }], total: -10, refusedBeforeProposal: true },
  // Refused before a proposal exists (agent tool, MCP schema and store all require whole cents), so it is
  // only exercised by buildDiff here and never reaches approval or the store.
  { name: "fractional cents", costs: [{ ...vet, amount: 40.055 }], total: 44.07, refusedBeforeProposal: true },
  { name: "50 lines", costs: Array.from({ length: 50 }, () => ({ ...vet, amount: 1 })), total: 55 },
];

for (const fixture of cases) {
  test(`buildDiff bill preview: ${fixture.name}`, () => {
    const params = { costs: structuredClone(fixture.costs) };
    const original = structuredClone(params);
    const diff = buildDiff("upsert_visit", params, fixture.existing);
    const costs = diff.changes.find((c) => c.field === "costs");
    assert.deepEqual(costs.after, applyOfficeCharge(fixture.costs));
    assert.deepEqual(costs.before, fixture.existing?.costs ?? null);
    assert.deepEqual(diff.changes.find((c) => c.field === "totalCost"), {
      field: "totalCost", before: fixture.existing?.totalCost ?? null,
      after: fixture.total, derived: true, highRisk: true,
    });
    if (fixture.note) assert.ok(costs.notes.includes(fixture.note));
    if (costs.after.some((c) => c.type === "office-charge")) {
      assert.ok(costs.notes.includes("office charge calculated by the server"));
    }
    assert.deepEqual(params, original, "preview must not mutate agent params");
  });
}

test("proposals without costs keep their existing diff", () => {
  assert.deepEqual(buildDiff("upsert_visit", { diagnosis: "Review" }, old).changes, [
    { field: "diagnosis", before: null, after: "Review", appended: false, highRisk: false },
  ]);
});

test("costs still get a calculated total when the preview matches the existing bill", () => {
  const diff = buildDiff("upsert_visit", { costs: old.costs }, old);
  assert.deepEqual(diff.changes.find((c) => c.field === "costs").after, old.costs);
  assert.equal(diff.changes.find((c) => c.field === "totalCost").after, 590);
});

for (const fixture of cases.filter((c) => !c.refusedBeforeProposal)) {
  test(`gate/store integration: saved bill equals preview for ${fixture.name}`, async (t) => {
    const existing = fixture.existing && { id: "v-0001", patientId: "p-0001", ...fixture.existing };
    const temp = await createTempStore({ visits: existing ? [existing] : [] });
    t.after(() => temp.close());
    const gate = createApprovalGate({ store: temp.store });
    t.after(() => gate.cancelAll());
    const result = gate.propose("preview-session", "upsert_visit", {
      ...(existing ? { id: existing.id } : { patientId: "p-0001" }), costs: fixture.costs,
    }, "chat");
    // Updates read the existing record before the proposal enters the queue.
    while (!(await gate.list("preview-session")).length) await new Promise((resolve) => setImmediate(resolve));
    const proposal = (await gate.list("preview-session"))[0];
    await gate.whenRecorded(proposal.id);
    assert.equal(await gate.approve("preview-session", proposal.id), true);
    const approved = await result;
    assert.equal(approved.approved, true);
    const saved = (await temp.store.listVisits()).find((v) => v.id === approved.record.id);
    assert.deepEqual(saved.costs, proposal.changes.find((c) => c.field === "costs").after);
    assert.equal(saved.totalCost, proposal.changes.find((c) => c.field === "totalCost").after);
    assert.equal(saved.totalCost, totalOf(saved.costs));
  });
}

test("proposal audit fields exclude server-derived totalCost", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  let fields;
  const gate = createApprovalGate({ store: temp.store, workflow: {
    async proposal(input) { fields = input.fields; return { eventId: "proposal-event" }; },
    async proposalTerminal() {},
  } });
  t.after(() => gate.cancelAll());
  const result = gate.propose("audit-session", "upsert_visit", { costs: [vet] }, "chat");
  const proposal = (await gate.list("audit-session"))[0];
  await gate.whenRecorded(proposal.id);
  assert.deepEqual(fields, ["costs"]);
  assert.equal(proposal.changes.find((c) => c.field === "totalCost")?.derived, true);
  await gate.cancelAll();
  await result;
});
