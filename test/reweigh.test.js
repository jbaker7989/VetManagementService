import test from 'node:test';
import assert from 'node:assert/strict';
import { createTempStore, startTestApp } from './helpers/app.js';
import { buildDiff } from '../lib/approvalGate.js';
import { createApp } from '../server.js';
import { serve, signIn, call, clinicEnv, machine, TOKENS } from './helpers/audit-history.js';
import { startOidcProvider } from './helpers/oidc-provider.js';
import { calculateDose } from '../lib/rx/dose.js';
import { createDrugCatalog } from '../lib/rx/drugCatalog.js';

const patient = { id: 'p-reweigh', name: 'Synthetic Dog', species: 'dog', weightKg: 30, owner: {} };
const old = '2020-01-01T00:00:00.000Z';

test('#76 integration: legacy same-value re-weigh timestamps the save and permits a dose', async t => {
  const f = await createTempStore({ patients: [patient] }); t.after(() => f.close());
  const before = Date.now();
  const saved = await f.store.upsertPatient({ id: patient.id, weightKg: 30 });
  assert.ok(Date.parse(saved.weightRecordedAt) >= before, 'legacy same-value save needs a fresh server timestamp');
  assert.equal(saved.weightRecordedAt, saved.updatedAt);
  const catalog = createDrugCatalog();
  const dose = calculateDose({ section: catalog.get('21 CFR 520.304'), labelAmountQuote: '2 mg per pound (/lb) of body weight once daily or 1 mg/lb twice daily.', patient: saved, now: Date.now() });
  assert.equal(dose.kind, 'calculated');
});

for (const [name, fields, weight, date] of [
  ['changed', { weightKg: 30.2 }, 30.2, 'fresh'],
  ['unchanged', { weightKg: 30 }, 30, 'fresh'],
  ['null', { weightKg: null }, null, null],
  ['omitted', { breed: 'Mixed' }, 30, old],
]) test(`#76 integration: ${name} weight write follows K1`, async t => {
  const f = await createTempStore({ patients: [{ ...patient, weightRecordedAt: old }] }); t.after(() => f.close());
  const before = Date.now();
  const saved = await f.store.upsertPatient({ id: patient.id, ...fields });
  assert.equal(saved.weightKg, weight);
  if (date === 'fresh') { assert.ok(Date.parse(saved.weightRecordedAt) >= before); assert.equal(saved.weightRecordedAt, saved.updatedAt); }
  else assert.equal(saved.weightRecordedAt, date);
});

test('#76 unit: diff keeps an unchanged positive weight marker only', () => {
  const diff = buildDiff('upsert_patient', { id: patient.id, weightKg: 30, name: patient.name, species: 'dog' }, patient);
  assert.equal(diff.changes.length, 1);
  assert.equal(diff.changes[0].field, 'weightKg');
  assert.deepEqual(diff.changes[0].notes, ['weight re-confirmed']);
  assert.equal(buildDiff('upsert_patient', { id: patient.id, weightKg: null }, { ...patient, weightKg: null }).changes.length, 0);
});

test('#76 unit: confirmation button follows configured weight age and positive-weight policy', async () => {
  const { needsWeightConfirmation } = await import('../public/rx.js');
  const now = Date.parse('2026-12-24T00:00:00Z');
  const ctx = { weightKg: 30, weightMaxAgeDays: 2 };
  assert.equal(needsWeightConfirmation(ctx, now), true);
  assert.equal(needsWeightConfirmation({ ...ctx, weightRecordedAt: '2026-12-22T00:00:00Z' }, now), false);
  assert.equal(needsWeightConfirmation({ ...ctx, weightRecordedAt: '2026-12-21T23:59:59Z' }, now), true);
  for (const weightKg of [null, 0, -1]) assert.equal(needsWeightConfirmation({ ...ctx, weightKg }, now), false);
});

async function local(t, opts = {}) {
  const f = await startTestApp({ patients: [{ ...patient, weightRecordedAt: old }], ...opts });
  t.after(() => f.close());
  const confirm = (body, id = patient.id) => f.fetch(`/api/patients/${id}/confirm-weight`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'vet-agent' }, body: JSON.stringify(body) });
  return { ...f, confirm };
}

test('#76 integration: local confirmation is fresh, audited once and returns no owner data', async t => {
  const f = await local(t);
  const res = await f.confirm({ weightKg: 30 }); assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.weightKg, 30); assert.ok(Date.parse(body.weightRecordedAt) > Date.parse(old));
  assert.equal(body.owner, undefined);
  const events = await f.store.listAuditEvents({ action: 'patient.weight_confirmed' });
  assert.equal(events.length, 1); assert.equal(events[0].outcome, 'success');
  assert.equal(events[0].target.id, patient.id);
  const revision = (await f.store.listChanges()).find(change => change.eventId === events[0].eventId);
  assert.ok(revision); assert.equal(revision.after.weightRecordedAt, body.weightRecordedAt);
  assert.equal((await f.store.findPatient({ id: patient.id })).weightRecordedAt, body.weightRecordedAt);
  assert.equal((await f.approvals.list(f.sessionId)).length, 0); assert.equal(f.sessions.length, 0);
});

test('#76 integration: confirmation rejects changed, invalid and missing weights without writes', async t => {
  const f = await local(t);
  for (const body of [{ weightKg: 31 }, { weightKg: null }, { weightKg: 0 }, { weightKg: -1 }, { weightKg: '30' }, {}, { weightKg: 30, weightRecordedAt: old }]) {
    assert.equal((await f.confirm(body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await f.confirm({ weightKg: 30 }, 'missing')).status, 404);
  assert.equal((await f.store.findPatient({ id: patient.id })).weightRecordedAt, old);
  assert.equal((await f.store.listAuditEvents({ action: 'patient.weight_confirmed' })).filter(e => e.outcome === 'success').length, 0);
});

test('#76 integration: store confirmation rechecks the current weight and retries idempotently', async t => {
  const f = await createTempStore({ patients: [{ ...patient, weightRecordedAt: old }] }); t.after(() => f.close());
  await f.store.upsertPatient({ id: patient.id, weightKg: 31 });
  await assert.rejects(f.store.confirmPatientWeight({ patientId: patient.id, weightKg: 30 }), e => e.status === 400);
  const context = { requestId: '76-confirm-retry' };
  const first = await f.store.confirmPatientWeight({ patientId: patient.id, weightKg: 31 }, context);
  const retry = await f.store.confirmPatientWeight({ patientId: patient.id, weightKg: 31 }, context);
  assert.deepEqual(first.record, retry.record); assert.equal(retry.replayed, true);
  assert.equal((await f.store.listAuditEvents({ action: 'patient.weight_confirmed' })).length, 1);
});

test('#76 integration: failed confirmation audit rolls back its timestamp and revision', async t => {
  const f = await createTempStore({ patients: [{ ...patient, weightRecordedAt: old }], storeOptions: { hooks: { beforeCommit() { throw new Error('synthetic commit failure'); } } } });
  t.after(() => f.close());
  await f.store.listPatients();
  const revisionsBefore = await f.store.listChanges();
  await assert.rejects(f.store.confirmPatientWeight({ patientId: patient.id, weightKg: 30 }), /synthetic commit failure/);
  assert.equal((await f.store.findPatient({ id: patient.id })).weightRecordedAt, old);
  assert.equal((await f.store.listAuditEvents({ action: 'patient.weight_confirmed' })).length, 0);
  assert.deepEqual(await f.store.listChanges(), revisionsBefore);
});

test('#76 integration: authenticated staff can confirm; machine clients cannot', async t => {
  const f = await createTempStore({ patients: [{ ...patient, weightRecordedAt: old }] }); t.after(() => f.close());
  const provider = await startOidcProvider({ subject: 'oidc|staff-1' }); t.after(() => provider.close());
  const env = clinicEnv({ issuer: provider.issuer, members: [{ sub: 'oidc|staff-1', id: 'staff-1', role: 'staff' }] });
  const running = await serve(createApp({ dataStore: f.store, env, allowLoopbackOIDCForTests: true })); t.after(() => running.close());
  const headers = { ...await signIn(running.base, provider), 'Content-Type': 'application/json' };
  const route = `/api/patients/${patient.id}/confirm-weight`;
  assert.equal((await call(running.base, route, { method: 'POST', headers, body: { weightKg: 30 } })).status, 200);
  assert.equal((await call(running.base, route, { method: 'POST', headers: { ...machine(TOKENS.read), 'Content-Type': 'application/json' }, body: { weightKg: 30 } })).status, 403);
  assert.equal((await f.store.listAuditEvents({ action: 'patient.weight_confirmed' })).filter(e => e.outcome === 'success').length, 1);
});
