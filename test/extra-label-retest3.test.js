// Round 5 re-test 3 of #52 (Claude tester): probes around 4b38dca (species changes re-check saved extra-label
// records; patientProblem preflight on upsert_patient, MCP proposals and Rx patient corrections).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTempStore } from './helpers/app.js';
import { createApp } from '../server.js';
import { createApprovalGate } from '../lib/approvalGate.js';
import { createVetTools } from '../lib/tools.js';
import { serve, signIn, call, clinicEnv } from './helpers/audit-history.js';
import { startOidcProvider } from './helpers/oidc-provider.js';

const extra = {
  name: 'Synthetic extra-label drug', dosage: '1 mg/kg', frequency: 'daily', route: 'oral', instructions: '',
  extraLabel: true, extraLabelJustification: 'Synthetic justification for a different indication.',
  extraLabelDeparture: ['indication'],
};

async function fixture(t) {
  const temp = await createTempStore({
    patients: [
      { id: 'dog', name: 'Synthetic dog', species: 'dog', owner: { name: 'Synthetic dog owner' } },
      { id: 'cat', name: 'Synthetic cat', species: 'cat', owner: { name: 'Synthetic cat owner' } },
    ],
    visits: [{ id: 'visit', patientId: 'dog', status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] }],
  });
  t.after(() => temp.close());
  await temp.store.checkReady();
  return temp;
}
const snapshot = async (store) => ({ patients: await store.listPatients(), visits: await store.listVisits() });

test('re-test 3 #52 integration: species preflight edges (unchanged, re-sent, cleared, unknown patient)', async (t) => {
  const { store } = await fixture(t);
  await store.upsertVisit({ id: 'visit', medications: [extra] });
  // Re-sending the same species, or omitting it, is not a change.
  assert.equal(await store.patientProblem({ id: 'dog', species: 'dog' }), null);
  assert.equal(await store.patientProblem({ id: 'dog', name: 'Renamed' }), null);
  // Clearing the species fails closed like an unrecorded species at prescribing time.
  assert.match(await store.patientProblem({ id: 'dog', species: '' }), /visit visit.*withdrawalTime/);
  // An unknown patient id has no saved records to check.
  assert.equal(await store.patientProblem({ id: 'no-such-patient', species: 'cattle' }), null);
});

// FAILS (bug): a move-only change (no new medications) is checked with no patient lookup (rx is null in
// lib/store.js mutate, so applyVisit sees the destination species as unrecorded). Moving a visit that holds a
// companion-animal extra-label record to another companion animal is refused at save, although the preflight
// (prescriptionProblem) accepts it, so the tool queues a change that approval can never save.
test('re-test 3 #52 integration: moving a visit with a companion extra-label record to another companion animal succeeds', async (t) => {
  const { store } = await fixture(t);
  await store.upsertVisit({ id: 'visit', medications: [extra] });
  assert.equal(await store.prescriptionProblem({ id: 'visit', patientId: 'cat' }), null, 'preflight accepts the move');
  await store.upsertVisit({ id: 'visit', patientId: 'cat' });
  assert.equal((await store.listVisits())[0].patientId, 'cat');
  // Once the visit is moved to another patient, its entries no longer belong to the old patient.
  assert.equal(await store.patientProblem({ id: 'dog', species: 'cattle' }), null);
  assert.match(await store.patientProblem({ id: 'cat', species: 'cattle' }), /visit visit.*withdrawalTime/);
});

// Approval-time defence: a species change that was valid when queued is refused at approval when an
// incomplete extra-label entry was saved for the patient in the meantime.
test('re-test 3 #52 integration: a queued species change is refused at approval after an extra-label entry lands', async (t) => {
  const { store } = await fixture(t);
  const proposals = [];
  const tool = createVetTools(store, async (name, params) => { proposals.push({ name, params }); return { approved: false }; }, 'chat')
    .find((x) => x.name === 'upsert_patient');
  await tool.execute('retest3-species', { id: 'dog', species: 'cattle' });
  assert.equal(proposals.length, 1, 'valid when queued: no extra-label records yet');
  await store.upsertVisit({ id: 'visit', medications: [extra] });
  const before = await snapshot(store);
  await assert.rejects(store.upsertPatient(proposals[0].params), /Species change refused: visit visit.*withdrawalTime/);
  assert.deepEqual(await snapshot(store), before);
});

// #131 (was a test.todo): revertChange wrote the earlier record directly, so reverting a cattle -> dog species
// correction put the patient back to cattle without re-checking an extra-label record saved meanwhile. It now
// runs #52's species-change check against the post-revert visits and needs #53's --force-prescription --reason.
test('follow-up #131: revert of a species change re-checks extra-label records', async (t) => {
  const temp = await createTempStore({
    patients: [{ id: 'herd', name: 'Synthetic herd', species: 'cattle', owner: { name: 'Synthetic herd owner' } }],
    visits: [{ id: 'herd-visit', patientId: 'herd', status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] }],
  });
  t.after(() => temp.close());
  const { store } = temp;
  await store.upsertPatient({ id: 'herd', species: 'dog' });
  await store.upsertVisit({ id: 'herd-visit', medications: [extra] });
  const change = (await store.listChanges()).find((c) => c.type === 'patient' && c.recordId === 'herd' && c.before?.species === 'cattle');
  const before = await snapshot(store);
  await assert.rejects(store.revertChange(change.id), (error) => error.code === 'PRESCRIPTION_SPECIES' && /visit herd-visit /.test(error.message));
  await assert.rejects(store.revertChange(change.id, { force: true }), { code: 'PRESCRIPTION_SPECIES' });
  assert.deepEqual(await snapshot(store), before, 'refused: still dog, nothing changed');
  await store.revertChange(change.id, { forcePrescription: { reason: 'Herd species confirmed by the attending vet' } });
  assert.equal((await store.listPatients())[0].species, 'cattle');
  assert.equal((await store.listAuditEvents({ limit: 1000 })).filter((e) => e.action === 'prescription.force_species').length, 1);
});

test('re-test 3 #52 e2e: an Rx patient correction to a food animal is refused with 400 and never queued', async (t) => {
  const temp = await createTempStore({
    patients: [{ id: 'p-rx', name: 'Synthetic dog', species: 'dog', breed: 'Collie', weightKg: 10, weightRecordedAt: new Date().toISOString(),
      owner: { name: 'Synthetic owner' } }],
    visits: [{ id: 'v-rx', patientId: 'p-rx', assignedVeterinarian: 'Dr. Priya Nair', medications: [], status: 'checked-in' }],
  });
  await temp.store.upsertVisit({ id: 'v-rx', medications: [extra] });
  const provider = await startOidcProvider({ subject: 'oidc|vet-1' });
  const approvals = createApprovalGate({ store: temp.store, timeoutMs: 60000 });
  const roster = [{ id: 'vet-001', name: 'Dr. Priya Nair', staffId: 'vet-1' }];
  const running = await serve(createApp({ dataStore: temp.store, approvals,
    veterinarians: { list: async () => roster, listSync: () => roster },
    rxAgent: { consult: async () => ({ ok: true, conversationId: 'test', recommendation: { options: [], questions: [] } }) },
    rxEnablement: { status: async () => ({ enabled: true }) },
    env: clinicEnv({ issuer: provider.issuer, members: [{ sub: 'oidc|vet-1', id: 'vet-1', role: 'veterinarian' }] }), allowLoopbackOIDCForTests: true,
  }));
  const headers = { ...await signIn(running.base, provider), 'Content-Type': 'application/json' };
  const sessionId = JSON.parse((await call(running.base, '/api/session', { method: 'POST', headers, body: {} })).body).sessionId;
  t.after(async () => { await approvals.cancelSession(sessionId); await running.close(); await provider.close(); await temp.close(); });
  const before = await snapshot(temp.store);

  const refused = await call(running.base, '/api/visits/v-rx/rx-proposals', { method: 'POST', headers,
    body: { sessionId, kind: 'patient', fields: { species: 'goat' } } });
  assert.equal(refused.status, 400, refused.body);
  assert.match(JSON.parse(refused.body).error, /visit v-rx.*withdrawalTime/);
  assert.deepEqual(await approvals.list(sessionId), []);
  assert.deepEqual(await snapshot(temp.store), before);

  // A correction that does not touch species still queues normally.
  const ok = await call(running.base, '/api/visits/v-rx/rx-proposals', { method: 'POST', headers,
    body: { sessionId, kind: 'patient', fields: { breed: 'Mixed' } } });
  assert.equal(ok.status, 202, ok.body);
});
