// #196 CLN-01 end-to-end: real HTTP server, real OIDC sign-in fixture, real SQLite store and approval gate.
// The prescriber's entries are saved through the normal approval queue. Then the prescriber amends a controlled entry
// and voids another through POST /api/visits/:id/prescriptions/:index/correction, and sees the state and history in the
// visit list the page renders and in the admin controlled-substance report. Synthetic records only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
import { historyLines, prescriptionStates } from '../lib/prescriptionHistory.js';

const members = [
  { sub: 'oidc|admin-1', id: 'admin-1', role: 'admin' },
  { sub: 'oidc|vet', id: 'vet', role: 'veterinarian' },
  { sub: 'oidc|vet2', id: 'vet2', role: 'veterinarian' },
  { sub: 'oidc|desk', id: 'desk', role: 'staff' },
];
const roster = [
  { id: 'v1', name: 'Dr. Priya Nair', staffId: 'vet', deaRegistration: 'AN1234563', deaExpiresAt: '2099-12-31' },
  { id: 'v2', name: 'Dr. Mateo Rivera', staffId: 'vet2' },
];
const bup = { name: 'buprenorphine', dosage: '0.02 mg/kg', frequency: 'q8h', route: 'buccal', instructions: 'Synthetic fixture',
  quantityDispensed: 3, quantityUnits: 'mL' };
const carprofen = { name: 'Carprofen', dosage: '1 tablet', frequency: 'q24h', route: 'oral', instructions: 'Synthetic fixture' };
const XSS = '<img src=x onerror=window.rxXss=1> wrong patient';

async function fixture(t) {
  const rosterDir = await mkdtemp(path.join(os.tmpdir(), 'rx196-e2e-'));
  const rosterPath = path.join(rosterDir, 'vets.json');
  await writeFile(rosterPath, JSON.stringify(roster));
  const veterinarians = createVeterinarianRoster({ path: rosterPath });
  const temp = await createTempStore({ storeOptions: { veterinarians } });
  await temp.store.bindClinic('north');
  const desk = { type: 'staff', id: 'desk', clinicId: 'north', role: 'staff' };
  const patient = await temp.store.upsertPatient({ name: 'Rex', species: 'dog', owner: { name: 'Owner One' } }, { actor: desk });
  const visit = await temp.store.upsertVisit({ patientId: patient.id, status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair' }, { actor: desk });
  const claims = {};
  const provider = await startOidcProvider({ subject: 'oidc|vet', claims });
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 60000 });
  const running = await serve(createApp({ dataStore: temp.store, approvals: gate, veterinarians,
    env: clinicEnv({ issuer: provider.issuer, members }), allowLoopbackOIDCForTests: true }));
  t.after(async () => { await gate.cancelAll(); await running.close(); await provider.close(); await temp.close(); await rm(rosterDir, { recursive: true, force: true }); });
  const as = async (sub) => { claims.sub = sub; return { ...await signIn(running.base, provider), 'Content-Type': 'application/json' }; };
  return { ...temp, gate, base: running.base, as, visitId: visit.id };
}

// The normal prescribing workflow: an agent proposal, approved by the prescriber on the approval screen.
async function prescribeThroughQueue(f, headers, medications) {
  const sessionId = JSON.parse((await call(f.base, '/api/session', { method: 'POST', headers, body: {} })).body).sessionId;
  f.gate.propose(sessionId, 'upsert_visit', { id: f.visitId, medications }, 'chat');
  while (!(await f.gate.list(sessionId)).length) await new Promise(setImmediate);
  const id = (await f.gate.list(sessionId))[0].id;
  await f.gate.whenRecorded(id);
  const approved = await call(f.base, `/api/actions/${id}/approve`, { method: 'POST', headers, body: { sessionId } });
  assert.equal(approved.status, 200, approved.body);
}

const visitOf = async (f, headers) => JSON.parse((await call(f.base, '/api/visits', { headers })).body).find((v) => v.id === f.visitId);
const correct = (f, headers, index, body) => call(f.base, `/api/visits/${f.visitId}/prescriptions/${index}/correction`, { method: 'POST', headers, body });

test('e2e AC1–AC4: the prescriber amends a controlled entry and voids another, and sees the history in the visit view and report', async (t) => {
  const f = await fixture(t);
  const vet = await f.as('oidc|vet');
  await prescribeThroughQueue(f, vet, [bup, carprofen]);
  let visit = await visitOf(f, vet);
  assert.equal(visit.medications.length, 2);
  const expected = (index) => ({ name: visit.medications[index].name, prescribedAt: visit.medications[index].prescribedAt });

  // AC1: other staff and machine clients are refused, durably, and nothing changes.
  const amendBody = { kind: 'amend', reason: 'Quantity entered wrongly', expected: expected(0), replacement: { ...bup, quantityDispensed: 2 }, idempotencyKey: randomUUID() };
  for (const sub of ['oidc|vet2', 'oidc|desk']) {
    const denied = await correct(f, await f.as(sub), 0, amendBody);
    assert.equal(denied.status, 403, `${sub}: ${denied.body}`);
    assert.equal(denied.headers['cache-control'], 'no-store');
  }
  assert.equal((await correct(f, { ...machine(TOKENS.auditExport), 'Content-Type': 'application/json' }, 0, amendBody)).status, 403);
  const denied = (await f.store.listAuditEvents()).filter((e) => e.outcome === 'denied');
  assert.equal(denied.filter((e) => e.action === 'prescription.correction' && e.metadata.reason === 'permission_denied').length, 2, 'each staff refusal is recorded');
  assert.ok(denied.some((e) => e.action === 'request_guard'), 'the machine client is refused (durably) by the request guard');
  assert.equal((await f.store.listControlledSubstanceLog({ from: '2000-01-01', to: '2099-12-31' })).length, 1);

  // AC1: a blank reason is refused before anything is read.
  const vetAgain = await f.as('oidc|vet');
  assert.equal((await correct(f, vetAgain, 0, { ...amendBody, reason: '   ' })).status, 400);

  // AC1–AC3: the original prescriber amends the controlled entry.
  const amended = await correct(f, vetAgain, 0, amendBody);
  assert.equal(amended.status, 200, amended.body);
  const amendResult = JSON.parse(amended.body);
  assert.deepEqual(amendResult.prescriptions.map((s) => s.state), ['superseded', 'current', 'current']);
  assert.equal(amendResult.replayed, false);

  // AC1.c: a retry of the same submission returns the prior outcome.
  const retried = await correct(f, vetAgain, 0, amendBody);
  assert.equal(retried.status, 200);
  assert.equal(JSON.parse(retried.body).replayed, true);

  // AC2.b: the superseded original cannot be corrected again.
  assert.equal((await correct(f, vetAgain, 0, { ...amendBody, idempotencyKey: randomUUID() })).status, 409);

  // Void the ordinary entry, with a reason that would be markup if rendered unsafely.
  const voided = await correct(f, vetAgain, 1, { kind: 'void', reason: XSS, expected: expected(1), idempotencyKey: randomUUID() });
  assert.equal(voided.status, 200, voided.body);

  // AC4: the visit list the page renders carries the state and the linked history.
  visit = await visitOf(f, vetAgain);
  assert.equal(visit.medications.length, 3);
  assert.equal(visit.prescriptionCorrections.length, 2);
  const states = prescriptionStates(visit);
  assert.deepEqual(states.map((s) => s.state), ['superseded', 'voided', 'current']);
  assert.equal(states[0].replacedBy, 2);
  assert.equal(states[2].replaces, 0);
  assert.ok(historyLines(visit, 0).some((line) => /Superseded/.test(line) && /Quantity entered wrongly/.test(line)));
  assert.ok(historyLines(visit, 1).some((line) => line.includes(XSS)), 'history is plain text; the page sets it with textContent');

  // AC3/AC4: the admin report shows the correction row and each original's status.
  const today = new Date().toISOString().slice(0, 10);
  const admin = await f.as('oidc|admin-1');
  const report = await call(f.base, `/api/controlled-substances/export?from=${today}&to=${today}`, { headers: admin });
  assert.equal(report.status, 200, report.body);
  const rows = parseCsv(report.body);
  assert.equal(rows.length, 3);
  const original = rows.find((r) => r.correction === '' && r.quantity === '3');
  const replacement = rows.find((r) => r.correction === '' && r.quantity === '2');
  const correctionRow = rows.find((r) => r.correction === 'amend');
  assert.equal(original.status, 'superseded');
  assert.equal(replacement.status, 'current');
  assert.equal(correctionRow.corrects_entry_id, original.entry_id);
  assert.equal(correctionRow.approved_by, 'vet');
  assert.equal(correctionRow.event_id, replacement.event_id);
  assert.deepEqual(await f.store.verifyControlledSubstanceLog(), { ok: true, count: 3 });

  // AC4.b: audit evidence never carries the free-text reason.
  const events = (await f.store.listAuditEvents()).filter((e) => e.action.startsWith('prescription.'));
  assert.ok(events.some((e) => e.action === 'prescription.amended' && e.actor.id === 'vet'));
  assert.ok(events.some((e) => e.action === 'prescription.voided'));
  assert.doesNotMatch(JSON.stringify(events), /Quantity entered wrongly|onerror/);
});
