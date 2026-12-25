import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDrugCatalog } from '../lib/rx/drugCatalog.js';
import { buildCatalog } from '../scripts/build-catalog.js';
import { createTempStore } from './helpers/app.js';
import { attachDoses } from '../lib/rx/uiContracts.js';
import { createApp } from '../server.js';
import { createApprovalGate } from '../lib/approvalGate.js';
import { serve, signIn, call, clinicEnv } from './helpers/audit-history.js';
import { startOidcProvider } from './helpers/oidc-provider.js';

const xml = await readFile(new URL('./fixtures/dea-part1308.xml', import.meta.url), 'utf8');
const dea = () => import('../lib/rx/dea.js');
const catalog = createDrugCatalog();
const medication = { name: 'Butorphanol tablets', fdaReference: '21 CFR 520.246', dosage: '1 mg', frequency: 'Daily', quantity: '1', route: 'oral', instructions: 'As directed' };
const patient = { id: 'p-dea', name: 'DEA Dog', species: 'dog', owner: { name: 'Test Owner' } };
const visit = { id: 'v-dea', patientId: patient.id, assignedVeterinarian: 'Dr. Priya Nair', medications: [], status: 'checked-in' };

test('DEA unit: raw fixture parses schedules II–V and excludes exception prose', async () => {
  const { parseDeaSchedules } = await dea();
  const schedules = parseDeaSchedules(xml);
  for (const schedule of ['II', 'III', 'IV', 'V']) assert.ok(schedules[schedule].length > 0);
  assert.ok(schedules.IV.includes('butorphanol'));
  assert.ok(!schedules.II.includes('nalbuphine'));
});
for (const [name, expected] of [['Pentobarbital sodium', 'II'], ['Ketamine hydrochloride', 'III'], ['Butorphanol tartrate', 'IV'], ['Pregabalin', 'V']]) {
  test(`DEA unit: ${name} is C-${expected}`, async () => {
    const { scheduleFor, parseDeaSchedules } = await dea();
    assert.equal(scheduleFor({ name }, { schedules: parseDeaSchedules(xml) }), expected);
    const real = catalog.search({ query: name }).results.find(d => d.name.toLowerCase().includes(name.split(' ')[0].toLowerCase()));
    assert.ok(real, `Bundled catalog contains ${name}`);
    assert.equal(real.deaSchedule, expected);
  });
}
test('DEA unit: whole ingredient matching excludes similar names and incidental label mentions', async () => {
  const { scheduleFor, parseDeaSchedules } = await dea();
  const options = { schedules: parseDeaSchedules(xml) };
  assert.equal(scheduleFor({ name: 'Nalbuphine hydrochloride', text: 'Buprenorphine is not an ingredient.' }, options), null);
  assert.equal(scheduleFor({ name: 'Notbuprenorphine' }, options), null);
  assert.equal(scheduleFor({ name: 'Carprofen', text: 'Do not use with ketamine.' }, options), null);
  assert.equal(scheduleFor({ name: 'Methylphenobarbital' }, { schedules: { IV: ['phenobarbital'] } }), null);
});
test('DEA catalog integration: every section exposes explicit schedule metadata', () => {
  for (const d of JSON.parse(readFileSyncCatalog()).drugs) assert.ok(Object.hasOwn(catalog.get(d.cfr), 'deaSchedule'));
});
function readFileSyncCatalog() { return readFileSync(new URL('../agent-home/rx/fda-approved-drugs.json', import.meta.url), 'utf8'); }
import { readFileSync } from 'node:fs';

test('DEA build integration: missing known ingredient fails before publication', async (t) => {
  const outputDir = await mkdtemp(path.join(os.tmpdir(), 'dea-build-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const source = { name: 'ecfr', floor: 1, run: async () => ({ catalog: { asOf: '2026-12-17', drugs: [{ name: 'Carprofen', cfr: '21 CFR 520.304' }] }, provenance: { asOf: '2026-12-17', inputs: [] } }) };
  await writeFile(path.join(outputDir, 'fda-approved-drugs.json'), '{"drugs":[]}\n');
  await assert.rejects(buildCatalog({ outputDir, sources: [source], dea: { xml: xml.replaceAll('Butorphanol', 'MissingSubstance'), overrides: [] } }), /dea:.*butorphanol/i);
  assert.equal(await readFile(path.join(outputDir, 'fda-approved-drugs.json'), 'utf8'), '{"drugs":[]}\n');
  assert.deepEqual(await readdir(outputDir), ['fda-approved-drugs.json']);
});
test('DEA SQLite integration: preflight and save refuse controlled reference and permit unscheduled entries', async (t) => {
  const f = await createTempStore({ patients: [patient], visits: [visit] }); t.after(() => f.close());
  // #51 replaced the MA-09 hard block: a scheduled entry needs a DEA registration, quantity and prescriber approval.
  const fields = { id: visit.id, medications: [{ ...medication, deaSchedule: null }] };
  const preflight = await f.store.prescriptionProblem(fields);
  assert.match(preflight, /"Butorphanol tablets" \(C-IV\) needs quantity dispensed and units/);
  assert.doesNotMatch(preflight, /prescriber-only approval/, 'approval is checked at save time, not before a proposal exists');
  await assert.rejects(f.store.upsertVisit({ id: visit.id, medications: [medication] }, { source: 'ui' }), /\(C-IV\) needs prescriber-only approval.*Nothing was saved/);
  assert.equal((await f.store.listVisits())[0].medications.length, 0);
  const plain = { ...medication, name: 'Carprofen', fdaReference: '21 CFR 520.304' };
  assert.equal(await f.store.prescriptionProblem({ id: visit.id, medications: [plain] }), null);
  await f.store.upsertVisit({ id: visit.id, medications: [plain] }, { source: 'ui' });
  assert.equal((await f.store.listVisits())[0].medications.length, 1);
});
test('DEA SQLite integration: legacy scheduled medication loads and unrelated edits save', async (t) => {
  const f = await createTempStore({ patients: [patient], visits: [{ ...visit, medications: [medication] }] }); t.after(() => f.close());
  assert.equal(await f.store.prescriptionProblem({ id: visit.id, status: 'closed' }), null);
  const saved = await f.store.upsertVisit({ id: visit.id, status: 'closed' }, { source: 'ui' });
  assert.equal(saved.status, 'closed'); assert.deepEqual(saved.medications, [medication]);
});
test('DEA HTTP projection unit: schedule comes from trusted section and cannot be forged by option', () => {
  const result = attachDoses({ options: [{ cfr: medication.fdaReference, deaSchedule: null }] }, { catalog, patient });
  assert.equal(result.options[0].deaSchedule, 'IV');
});

test('DEA HTTP end-to-end: controlled consultation stays visible, but proposal is refused before approval', async (t) => {
  const f = await createTempStore({ patients: [patient], visits: [visit] });
  const provider = await startOidcProvider({ subject: 'oidc|vet-dea' });
  const approvals = createApprovalGate({ store: f.store, timeoutMs: 60000 });
  const running = await serve(createApp({ dataStore: f.store, approvals,
    rxEnablement: { status: async () => ({ enabled: true }) },
    rxAgent: { consult: async () => ({ ok: true, recommendation: { catalogAsOf: catalog.asOf, options: [{ name: 'Butorphanol tablets', cfr: medication.fdaReference, deaSchedule: null, labelAmountQuote: '1 mg' }], questions: [] } }) },
    env: clinicEnv({ issuer: provider.issuer, members: [{ sub: 'oidc|vet-dea', id: 'vet-dea', role: 'veterinarian' }] }), allowLoopbackOIDCForTests: true,
  }));
  const headers = { ...await signIn(running.base, provider), 'Content-Type': 'application/json' };
  const sessionId = JSON.parse((await call(running.base, '/api/session', { method: 'POST', headers, body: {} })).body).sessionId;
  t.after(async () => { await approvals.cancelSession(sessionId); await running.close(); await provider.close(); await f.close(); });
  const request = (route, body) => call(running.base, route, { method: 'POST', headers, body: { sessionId, ...body } });
  const consultation = await request(`/api/visits/${visit.id}/rx-consultations`, { question: 'Pain options?' });
  assert.equal(consultation.status, 200, consultation.body);
  assert.equal(JSON.parse(consultation.body).recommendation.options[0].deaSchedule, 'IV');
  const response = await request(`/api/visits/${visit.id}/rx-proposals`, { kind: 'medication', medication });
  assert.equal(response.status, 400, response.body);
  assert.match(response.body, /Controlled substance \(C-IV\): not prescribed from Rx recommendations\. Record it manually for prescriber approval\./);
  assert.equal((await approvals.list(sessionId)).length, 0);
  assert.equal((await f.store.listVisits())[0].medications.length, 0);
});
