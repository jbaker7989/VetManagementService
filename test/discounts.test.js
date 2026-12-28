import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { costsError, applyOfficeCharge, totalOf } from '../lib/billing.js';
import { visitFields } from '../lib/schema.js';
import { createSessionTools } from '../lib/tools.js';
import { buildDiff } from '../lib/approvalGate.js';
import { createTempStore, startTestApp } from './helpers/app.js';

const fee = { item: 'Exam', type: 'vet-fee', amount: 100 };
const discount = { item: 'Courtesy', type: 'discount', amount: -20, reason: 'Courtesy adjustment' };
const Visit = z.object(visitFields);

test('discount unit: signs, reason bounds, cents and computed total are enforced', () => {
  for (const type of ['vet-fee', 'medication', 'procedure', 'other', undefined]) {
    const costs = [{ item: 'Invalid charge', amount: -1, type }];
    assert.match(costsError(costs), /nonnegative|at least 0/);
    if (type) assert.equal(Visit.safeParse({ costs }).success, false);
  }
  for (const invalid of [
    { ...discount, amount: 0 }, { ...discount, amount: 1 },
    { ...discount, reason: undefined }, { ...discount, reason: 'ab' },
    { ...discount, reason: '   ' }, { ...discount, reason: 'x'.repeat(201) },
    { ...discount, amount: -1.005 },
  ]) {
    assert.ok(costsError([fee, invalid]));
    assert.equal(Visit.safeParse({ costs: [fee, invalid] }).success, false);
  }
  for (const reason of ['abc', 'x'.repeat(200)]) {
    const costs = [fee, { ...discount, reason }];
    assert.equal(costsError(costs), null);
    assert.equal(Visit.safeParse({ costs }).success, true);
  }
  assert.equal(totalOf(applyOfficeCharge([fee, discount])), 90);
  assert.equal(costsError([fee, { ...discount, amount: -110 }]), null);
  assert.match(costsError([fee, { ...discount, amount: -110.01 }]), /total.*below|total.*at least/i);
  assert.equal(Visit.safeParse({ costs: [fee, { ...discount, amount: -110.01 }] }).success, false);
  // A forged office charge cannot conceal a negative computed total.
  assert.ok(costsError([fee, { ...discount, amount: -111 }, { item: 'Forged', type: 'office-charge', amount: 999 }]));
});

test('discount integration: store rejects invalid writes atomically and preserves legacy reads', async (t) => {
  const legacy = { id: 'v-old', patientId: 'p-test', costs: [{ item: 'Old fee', type: 'vet-fee', amount: -400 }], totalCost: -400 };
  const temp = await createTempStore({ visits: [legacy] });
  t.after(() => temp.close());
  assert.deepEqual((await temp.store.listVisits())[0].costs, legacy.costs);
  const updated = await temp.store.upsertVisit({ id: legacy.id, status: 'closed' });
  assert.deepEqual(updated.costs, legacy.costs);
  assert.equal(updated.totalCost, -400);
  for (const costs of [legacy.costs, [fee, { ...discount, reason: '' }], [fee, { ...discount, amount: -111 }]]) {
    await assert.rejects(temp.store.upsertVisit({ id: legacy.id, costs }), /Nothing was saved/);
    assert.equal((await temp.store.listVisits())[0].totalCost, -400);
  }
  const saved = await temp.store.upsertVisit({ id: legacy.id, costs: [fee, discount] });
  assert.equal(saved.totalCost, 90);
  assert.equal(saved.costs.find(c => c.type === 'office-charge').amount, 10);
  assert.equal(saved.costs.find(c => c.type === 'discount').reason, discount.reason);
  assert.equal((await temp.store.upsertVisit({ id: legacy.id, costs: [fee, { ...discount, amount: -110 }] })).totalCost, 0);
});

test('discount e2e: local review rejects sign mistakes and staff approve the exact discount bill via HTTP', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());
  const recorded = Promise.withResolvers();
  const approvals = { propose: (...args) => app.approvals.propose(...args.slice(0, 5), { ...args[5], onRecorded: recorded.resolve }) };
  const tool = createSessionTools({ store: app.store, approvals, sessionId: app.sessionId, context: 'chat' }).find(t => t.name === 'upsert_visit');
  const result = tool.execute('prepare', { patientId: 'p-test' });
  const { id } = await recorded.promise;
  await app.approvals.whenRecorded(id);
  const [proposal] = await (await app.fetch(`/api/actions?sessionId=${app.sessionId}`)).json();
  const review = (costs) => app.fetch(`/api/actions/${proposal.id}/approve`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'vet-agent' },
    body: JSON.stringify({ sessionId: app.sessionId, localFields: { costs } }),
  });
  const invalid = await review([{ ...fee, amount: -400 }]);
  assert.equal(invalid.status, 422);
  assert.match((await invalid.json()).error, /nonnegative|at least 0/);
  assert.deepEqual(await app.store.listVisits(), []);
  const preview = buildDiff('upsert_visit', { costs: [fee, discount] }, null).changes;
  assert.equal(preview.find(c => c.field === 'totalCost').after, 90);
  const response = await review([fee, discount]);
  assert.equal(response.status, 200);
  await result;
  const [saved] = await app.store.listVisits();
  assert.equal(saved.totalCost, 90);
  assert.deepEqual(saved.costs, preview.find(c => c.field === 'costs').after);
});
