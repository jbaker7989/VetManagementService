import { assertCatalogEnvelope } from "./helpers/catalog-contract.js";
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createApp } from '../server.js';
import { createApprovalGate } from '../lib/approvalGate.js';
import { createDrugCatalog } from '../lib/rx/drugCatalog.js';
import { calculateDose } from '../lib/rx/dose.js';
import { createTempStore } from './helpers/app.js';
import { serve, signIn, call, clinicEnv } from './helpers/audit-history.js';
import { startOidcProvider } from './helpers/oidc-provider.js';

const patient = { id: 'p-rx', name: 'Test Dog', species: 'dog', breed: 'Collie', weightKg: 10,
  weightRecordedAt: new Date().toISOString(), currentMedications: 'None', supplements: 'Fish oil',
  pregnancyLactation: 'Neither', environment: 'Indoor', owner: { name: 'Test Owner', phone: 'PRIVATE' } };
const visit = { id: 'v-rx', patientId: patient.id, assignedVeterinarian: 'Dr. Priya Nair', medications: [], status: 'checked-in' };
const catalog = createDrugCatalog();
const option = { name: 'Carprofen', cfr: '21 CFR 520.304', route: 'oral', rxOnly: true,
  labelAmountQuote: '2 mg per pound (/lb) of body weight once daily or 1 mg/lb twice daily.', cautions: [] };
const medication = { name: option.name, fdaReference: option.cfr, route: option.route,
  dosage: '44 mg', frequency: 'Once daily', quantity: '10 tablets', instructions: 'Give with food' };

const gateOn = { status: async () => ({ enabled: true }) };
async function rxFixture(t, { role = 'veterinarian', rxAgent, rxStatus, rxEnablement = gateOn, patients = [patient] } = {}) {
  const temp = await createTempStore({ patients, visits: [visit] });
  const provider = await startOidcProvider({ subject: 'oidc|vet-1' });
  const approvals = createApprovalGate({ store: temp.store, timeoutMs: 60000 });
  // MA-06 requires the synthetic prescriber to be linked to its OIDC account.
  const linkedRoster = [{ id: 'vet-001', name: visit.assignedVeterinarian, staffId: 'vet-1' }];
  const veterinarians = { list: async () => linkedRoster, listSync: () => linkedRoster };
  const running = await serve(createApp({ dataStore: temp.store, approvals, veterinarians, rxStatus, rxEnablement,
    rxAgent: rxAgent === undefined ? { consult: async () => ({ ok: true, conversationId: 'test', recommendation: {
      catalogAsOf: catalog.asOf, options: [{ ...option, dose: { kind: 'model-forged' }, tabletSuggestions: ['forged'] }, { ...option, cfr: '21 CFR 999.999' }], questions: [],
    } }) } : rxAgent,
    env: clinicEnv({ issuer: provider.issuer, members: [{ sub: 'oidc|vet-1', id: 'vet-1', role }] }), allowLoopbackOIDCForTests: true,
  }));
  const headers = { ...await signIn(running.base, provider), 'Content-Type': 'application/json' };
  const sessionId = JSON.parse((await call(running.base, '/api/session', { method: 'POST', headers, body: {} })).body).sessionId;
  const request = (route, body) => call(running.base, route, { headers, ...(body === undefined ? {} : { method: 'POST', body: { sessionId, ...body } }) });
  t.after(async () => { await approvals.cancelSession(sessionId); await running.close(); await provider.close(); await temp.close(); });
  return { ...temp, ...running, request, sessionId, approvals };
}

test('MA-03 unit: visibility requires both veterinarian role and explicit enabled status', async () => {
  const { canAskRx } = await import('../public/rx.js');
  for (const role of [null, 'staff', 'admin', 'veterinarian']) {
    for (const enabled of [false, true, undefined, 'true']) {
      assert.equal(canAskRx({ role }, { enabled }), role === 'veterinarian' && enabled === true);
    }
  }
});

test('MA-03 unit: prefill uses label identity; prescription requires all four vet confirmations', async () => {
  const { prescriptionPrefill, medicationPayload } = await import('../public/rx.js');
  assert.deepEqual(prescriptionPrefill(option), { name: option.name, fdaReference: option.cfr, route: 'oral', dosage: '', frequency: '', quantity: '', instructions: '' });
  assert.deepEqual(medicationPayload(medication), { kind: 'medication', medication });
  for (const key of ['dosage', 'frequency', 'quantity', 'instructions']) {
    assert.throws(() => medicationPayload({ ...medication, [key]: '  ' }), /required/i);
  }
});

test('MA-03 unit: each error state and loading/no-option has a distinct useful message', async () => {
  const { rxMessage } = await import('../public/rx.js');
  const states = ['loading', 'timeout', 502, 503, 422, 409, 'no-option'];
  assert.equal(new Set(states.map(rxMessage)).size, states.length);
  for (const [state, expected] of [[422, /verify manually/i], [409, /switched off/i], [503, /log.*unavailable/i], [502, /model/i], ['timeout', /timed out/i], ['no-option', /no approved option.*species/i]]) {
    assert.match(rxMessage(state), expected);
  }
});

test('MA-03 unit: corrections only include changed fields and preserve server-owned weight date', async () => {
  const { contextCorrections } = await import('../public/rx.js');
  assert.deepEqual(contextCorrections(patient, patient), {});
  assert.deepEqual(contextCorrections(patient, { ...patient, breed: 'Mixed', weightKg: '11' }), { breed: 'Mixed', weightKg: 11 });
  assert.deepEqual(contextCorrections(patient, { ...patient, weightRecordedAt: '2020-01-01T00:00:00.000Z' }), { weightDateCorrection: '2020-01-01T00:00:00.000Z' });
});

test('MA-03 integration: status is no-store, injectable and follows the agent and the #49 clinic gate by default', async (t) => {
  for (const [options, expected] of [[{}, true], [{ rxAgent: null }, false], [{ rxEnablement: { status: async () => ({ enabled: false }) } }, false], [{ rxStatus: () => ({ enabled: false }) }, false]]) {
    const f = await rxFixture(t, options);
    const response = await f.request('/api/rx/status');
    assert.equal(response.status, 200);
    assertCatalogEnvelope(JSON.parse(response.body), { enabled: expected }, true);
    assert.equal(response.headers['cache-control'], 'no-store');
  }
});

test('MA-03 integration: route replaces model dose/tablets using stored weight and catalog for each option', async (t) => {
  const f = await rxFixture(t);
  const response = await f.request('/api/visits/v-rx/rx-consultations', { question: 'Options?' });
  assert.equal(response.status, 200);
  const options = JSON.parse(response.body).recommendation.options;
  assert.deepEqual(options[0].dose, calculateDose({ section: catalog.get(option.cfr), labelAmountQuote: option.labelAmountQuote, patient, now: Date.now() }));
  assert.ok(Array.isArray(options[0].tabletSuggestions));
  assert.notDeepEqual(options[0].tabletSuggestions, ['forged']);
  assert.deepEqual(options[1].dose, { kind: 'unparseable', reason: 'quote-not-in-section' });
});

test('MA-03 integration: clinical context is audited, no-store, private and handles 404', async (t) => {
  const f = await rxFixture(t);
  const response = await f.request('/api/visits/v-rx/rx-context');
  assert.equal(response.status, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.breed, 'Collie');
  assert.equal(body.weightRecordedAt, patient.weightRecordedAt);
  assert.doesNotMatch(response.body, /PRIVATE|owner|Test Owner/);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal((await f.store.listAuditEvents({ action: 'rx_context_read' }))[0].outcome, 'success');
  assert.equal((await f.request('/api/visits/missing/rx-context')).status, 404);
  f.store.appendAuditEvent = async () => { throw new Error('offline'); };
  assert.equal((await f.request('/api/visits/v-rx/rx-context')).status, 503);
});

test('MA-03 integration: both clinical routes deny staff and admins before disclosure or proposal', async (t) => {
  for (const role of ['staff', 'admin']) {
    const f = await rxFixture(t, { role });
    assert.equal((await f.request('/api/visits/v-rx/rx-context')).status, 403);
    assert.equal((await f.request('/api/visits/v-rx/rx-proposals', { kind: 'medication', medication })).status, 403);
    assert.equal((await f.approvals.list(f.sessionId)).length, 0);
    assert.equal((await f.store.listAuditEvents({ action: 'rx_context_read' }))[0].outcome, 'denied');
  }
});

test('MA-03 integration: validated patient corrections and prescriptions wait for normal approval', async (t) => {
  const f = await rxFixture(t);
  for (const body of [{ kind: 'patient', fields: { breed: 'Mixed', supplements: 'None', pregnancyLactation: 'Unknown', environment: 'Outdoor' } }, { kind: 'medication', medication }]) {
    const response = await f.request('/api/visits/v-rx/rx-proposals', body);
    assert.equal(response.status, 202, response.body);
    const { pendingId } = JSON.parse(response.body);
    assert.ok((await f.approvals.list(f.sessionId)).some((action) => action.id === pendingId));
    assert.equal((await f.store.findPatient({ id: patient.id })).breed, 'Collie');
    assert.equal((await f.store.listVisits())[0].medications.length, 0);
    assert.equal((await f.request(`/api/actions/${pendingId}/approve`, {})).status, 200);
    if (body.kind === 'patient') break;
  }
  assert.equal((await f.store.findPatient({ id: patient.id })).breed, 'Mixed');
  const response = await f.request('/api/visits/v-rx/rx-proposals', { kind: 'medication', medication });
  const { pendingId } = JSON.parse(response.body);
  assert.equal((await f.store.listVisits())[0].medications.length, 0);
  assert.equal((await f.request(`/api/actions/${pendingId}/approve`, {})).status, 200);
  const saved = (await f.store.listVisits())[0].medications[0];
  assert.equal(saved.quantity, '10 tablets');
  assert.equal(saved.fdaReference, option.cfr);
  assert.ok((await f.store.listAuditEvents({ action: 'workflow.proposal' })).length >= 2);
});

test('MA-03 integration: proposals reject missing fields, arbitrary mutations and unknown visits', async (t) => {
  const f = await rxFixture(t);
  for (const body of [{ kind: 'medication', medication: { ...medication, quantity: '' } }, { kind: 'patient', fields: { owner: { name: 'Spoof' } } }, { kind: 'patient', fields: { weightRecordedAt: '2020-01-01' } }, { kind: 'patient', fields: {} }, { kind: 'medication', medication: { ...medication, route: 'injection' } }]) {
    assert.equal((await f.request('/api/visits/v-rx/rx-proposals', body)).status, 400);
  }
  assert.equal((await f.request('/api/visits/missing/rx-proposals', { kind: 'medication', medication })).status, 404);
  f.store.appendAuditEvent = async () => { throw new Error('offline'); };
  assert.equal((await f.request('/api/visits/v-rx/rx-proposals', { kind: 'medication', medication })).status, 503);
  assert.equal((await f.approvals.list(f.sessionId)).length, 0);
});

test('MA-03 wiring: Rx uses no HTML sink and is attached to the visit view', async () => {
  const source = await readFile(new URL('../public/rx.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /innerHTML|insertAdjacentHTML/);
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /attachAskRx/);
});

test('MA-03 integration: enqueue logging failure returns 503 with no callback disclosure or saved changes', async (t) => {
  const f = await rxFixture(t);
  const append = f.store.appendAuditEvent;
  f.store.appendAuditEvent = (event, ...rest) => {
    if (event.action === 'workflow.proposal') throw new Error('proposal log down');
    return append(event, ...rest);
  };
  const response = await f.request('/api/visits/v-rx/rx-proposals', { kind: 'patient', fields: { breed: 'Mixed' } });
  assert.equal(response.status, 503);
  assert.doesNotMatch(response.body, /pendingId/);
  assert.equal((await f.approvals.list(f.sessionId)).length, 0);
  assert.equal((await f.store.findPatient({ id: patient.id })).breed, 'Collie');
});

test('MA-03 integration: missing patients fail closed on both clinical routes and status errors stay off', async (t) => {
  const f = await rxFixture(t, { patients: [], rxStatus: () => { throw new Error('status down'); } });
  assert.equal((await f.request('/api/rx/status')).status, 503);
  assert.equal((await f.request('/api/visits/v-rx/rx-context')).status, 404);
  assert.equal((await f.request('/api/visits/v-rx/rx-proposals', { kind: 'patient', fields: { breed: 'Mixed' } })).status, 404);
});

test("attachDoses keeps a verified option when the dose calculator throws", async () => {
  const { attachDoses } = await import("../lib/rx/uiContracts.js");
  const option = { cfr: "21 CFR 520.304", labelAmountQuote: "x" };
  const out = attachDoses({ options: [option] }, { catalog: { get() { throw new Error("boom"); } }, patient: {} });
  assert.equal(out.options.length, 1);
  assert.deepEqual(out.options[0].dose, { kind: "unparseable", reason: "calculation-error" });
  assert.deepEqual(out.options[0].tabletSuggestions, []);
});

test('end-to-end #75: Ask Rx consultation returns tolerated tablet dose from stored patient weight', async (t) => {
  const f = await rxFixture(t, { patients: [{ ...patient, weightKg: 30 }] });
  const response = await f.request('/api/visits/v-rx/rx-consultations', { question: 'Pain options?' });
  assert.equal(response.status, 200);
  const tablet = JSON.parse(response.body).recommendation.options[0].tabletSuggestions[0];
  assert.equal(tablet?.deliveredMg, 125);
  assert.equal(tablet?.differencePct, -5.5);
});
