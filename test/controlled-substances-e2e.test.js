// #51 MA-09 end-to-end tests: real HTTP server, real OIDC sign-in fixture, real SQLite store and approval gate.
// A manual scheduled entry needs its prescriber's approval and lands in the log; the admin CSV export is
// admin-only, audited, CSV-escaped and range-validated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import { createApprovalGate } from '../lib/approvalGate.js';
import { createVeterinarianRoster } from '../lib/veterinarians.js';
import { createTempStore } from './helpers/app.js';
import { startOidcProvider } from './helpers/oidc-provider.js';
import { TOKENS, call, clinicEnv, machine, serve, signIn } from './helpers/audit-history.js';
import { parseCsv } from '../lib/csv.js';

const members = [
  { sub: 'oidc|admin-1', id: 'admin-1', role: 'admin' },
  { sub: 'oidc|vet', id: 'vet', role: 'veterinarian' },
  { sub: 'oidc|desk', id: 'desk', role: 'staff' },
];
const roster = [
  { id: 'v1', name: 'Dr. Priya Nair', staffId: 'vet', deaRegistration: 'AN1234563', deaExpiresAt: '2099-12-31' },
  { id: 'v2', name: 'Dr. Mateo Rivera' },
];
const manual = { name: 'buprenorphine', dosage: '0.02 mg/kg', frequency: 'q8h', route: 'buccal', instructions: 'Cheek pouch',
  quantityDispensed: 3, quantityUnits: 'mL' };

async function fixture(t) {
  const rosterDir = await mkdtemp(path.join(os.tmpdir(), 'cs-e2e-'));
  const rosterPath = path.join(rosterDir, 'vets.json');
  await writeFile(rosterPath, JSON.stringify(roster));
  const veterinarians = createVeterinarianRoster({ path: rosterPath });
  const temp = await createTempStore({
    patients: [{ id: 'p1', name: 'Rex', species: 'dog', owner: { name: 'Owner One' } }],
    visits: [{ id: 'visit', patientId: 'p1', status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] }],
    storeOptions: { veterinarians },
  });
  const claims = {};
  const provider = await startOidcProvider({ subject: 'oidc|vet', claims });
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 60000 });
  const running = await serve(createApp({ dataStore: temp.store, approvals: gate, veterinarians,
    env: clinicEnv({ issuer: provider.issuer, members }), allowLoopbackOIDCForTests: true }));
  t.after(async () => { await gate.cancelAll(); await running.close(); await provider.close(); await temp.close(); await rm(rosterDir, { recursive: true, force: true }); });
  const as = async (sub) => { claims.sub = sub; return { ...await signIn(running.base, provider), 'Content-Type': 'application/json' }; };
  return { ...temp, gate, base: running.base, as, rosterPath };
}

async function proposeAs(f, headers, medication) {
  const sessionId = JSON.parse((await call(f.base, '/api/session', { method: 'POST', headers, body: {} })).body).sessionId;
  const done = f.gate.propose(sessionId, 'upsert_visit', { id: 'visit', medications: [medication] }, 'chat');
  while (!(await f.gate.list(sessionId)).length) await new Promise(setImmediate);
  const id = (await f.gate.list(sessionId))[0].id;
  await f.gate.whenRecorded(id);
  const queue = async () => JSON.parse((await call(f.base, `/api/actions?sessionId=${sessionId}`, { headers })).body);
  const decide = (decision) => call(f.base, `/api/actions/${id}/${decision}`, { method: 'POST', headers, body: { sessionId } });
  return { id, done, queue, decide };
}

const exportUrl = (query) => `/api/controlled-substances/export?${new URLSearchParams(query)}`;

test('e2e AC5: a manual buprenorphine entry with no fdaReference needs the prescriber, not other staff', async (t) => {
  const f = await fixture(t);
  const desk = await proposeAs(f, await f.as('oidc|desk'), manual);
  const [action] = await desk.queue();
  assert.equal(action.prescriberOnly, true);
  assert.equal(action.prescribedBy, 'Dr. Priya Nair');
  assert.equal(action.canApprove, false);
  const medications = action.changes.find((change) => change.field === 'medications');
  assert.equal(medications.after[0].deaSchedule, 'III', 'the card previews the trusted schedule');
  assert.equal((await desk.decide('approve')).status, 403);
  assert.deepEqual((await f.store.listVisits())[0].medications, []);
  assert.equal((await desk.decide('reject')).status, 200);

  const vet = await proposeAs(f, await f.as('oidc|vet'), manual);
  assert.equal((await vet.queue())[0].canApprove, true);
  const approved = await vet.decide('approve');
  assert.equal(approved.status, 200, approved.body);
  const [saved] = (await f.store.listVisits())[0].medications;
  assert.equal(saved.deaSchedule, 'III');
  assert.equal(saved.deaRegistration, 'AN1234563');
  assert.equal(saved.quantityDispensed, 3);
  const log = await f.store.listControlledSubstanceLog({ from: '2000-01-01', to: '2099-12-31' });
  assert.equal(log.length, 1);
  assert.equal(log[0].approved_by, 'vet');
});

test('e2e AC1: a registration that expires before approval gets a clear 422 and nothing is saved', async (t) => {
  const f = await fixture(t);
  const vet = await proposeAs(f, await f.as('oidc|vet'), manual);
  assert.equal((await vet.queue())[0].canApprove, true);
  await writeFile(f.rosterPath, JSON.stringify([{ ...roster[0], deaExpiresAt: '2020-06-30' }, roster[1]]));
  const response = await vet.decide('approve');
  assert.equal(response.status, 422, response.body);
  assert.match(JSON.parse(response.body).error, /Dr\. Priya Nair's DEA registration expired on 2020-06-30.*Nothing was saved/);
  assert.deepEqual((await f.store.listVisits())[0].medications, []);
  assert.equal((await f.store.listControlledSubstanceLog({ from: '2000-01-01', to: '2099-12-31' })).length, 0);
});

test('e2e AC4: admin CSV export is audited, escaped, no-store and range-validated; others are refused', async (t) => {
  const f = await fixture(t);
  const vet = await proposeAs(f, await f.as('oidc|vet'), { ...manual, name: '=Ketamine', quantityDispensed: 2 });
  assert.equal((await vet.decide('approve')).status, 200);
  const today = new Date().toISOString().slice(0, 10);

  const admin = await f.as('oidc|admin-1');
  const response = await call(f.base, exportUrl({ from: today, to: today, drug: 'ketamine' }), { headers: admin });
  assert.equal(response.status, 200, response.body);
  assert.match(response.headers['content-type'], /^text\/csv/);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.match(response.headers['content-disposition'], /attachment; filename="controlled-substances-north-/);
  const rows = parseCsv(response.body);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].drug_name, "'=Ketamine");
  assert.equal(rows[0].schedule, 'III');
  assert.equal(rows[0].dea_registration, 'AN1234563');
  assert.equal(rows[0].approved_by, 'vet');
  const exported = (await f.store.listAuditEvents()).filter((e) => e.action === 'controlled_substance.export');
  assert.equal(exported.length, 1);
  assert.equal(exported[0].outcome, 'success');
  assert.equal(exported[0].actor.id, 'admin-1');
  assert.deepEqual(exported[0].metadata.filter, ['drug', 'from', 'to']);
  assert.equal(exported[0].metadata.returnedCount, 1);
  assert.equal(exported[0].metadata.format, 'csv');

  const none = await call(f.base, exportUrl({ from: today, to: today, drug: 'fentanyl' }), { headers: admin });
  assert.equal(parseCsv(none.body).length, 0);

  for (const query of [{ from: today }, { from: '2025-01-01', to: '2026-01-02' }, { from: '2026-02-30', to: '2026-03-01' }, { from: today, to: today, sort: 'x' }]) {
    const bad = await call(f.base, exportUrl(query), { headers: admin });
    assert.equal(bad.status, 400, JSON.stringify(query));
  }

  const vetHeaders = await f.as('oidc|vet');
  const denied = await call(f.base, exportUrl({ from: today, to: today }), { headers: vetHeaders });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers['cache-control'], 'no-store');
  const exporter = await call(f.base, exportUrl({ from: today, to: today }), { headers: machine(TOKENS.auditExport) });
  assert.equal(exporter.status, 403);
  const events = (await f.store.listAuditEvents()).filter((e) => e.action === 'controlled_substance.export');
  assert.equal(events.filter((e) => e.outcome === 'denied').length >= 1, true);
  assert.equal(events.filter((e) => e.outcome === 'success').length, 2);
});

test('e2e AC4: export fails closed when its audit event cannot be committed', async (t) => {
  const f = await fixture(t);
  const admin = await f.as('oidc|admin-1');
  const append = f.store.appendAuditEvent.bind(f.store);
  f.store.appendAuditEvent = async (event) => {
    if (event.action === 'controlled_substance.export') throw new Error('audit offline');
    return append(event);
  };
  const today = new Date().toISOString().slice(0, 10);
  const response = await call(f.base, exportUrl({ from: today, to: today }), { headers: admin });
  assert.equal(response.status, 503);
  assert.doesNotMatch(response.body, /drug_name/);
});
