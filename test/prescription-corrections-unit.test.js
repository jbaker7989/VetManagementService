// #196 CLN-01 unit tests: request parsing, the original prescriber's sign-off (#48 rule), target and state rules,
// the controlled-log correction row, the CSV status columns, retention of correction records and the readers that
// mean "current medications". Synthetic records only; no dose here is a recommendation.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PrescriptionCorrectionError, controlledCorrectionRow, controlledLogStatus, correctionLogEntryId, correctionSignOff, correctionTarget,
  currentMedications, findOriginalLogRow, parseCorrectionEntryId, parseCorrectionRequest, prescriptionStates, saveEvidence,
} from '../lib/prescriptionCorrections.js';
import { historyLines, orphanCorrections } from '../lib/prescriptionHistory.js';
import { GENESIS_HASH, controlledLogCsv, controlledLogHash, verifyControlledLogChain } from '../lib/controlledSubstances.js';
import { droppedPrescriptions } from '../lib/prescriptionRetention.js';
import { completePrescriptions, withoutServerFields } from '../lib/prescriptions.js';
import { clinicalContext } from '../lib/rx/uiContracts.js';
import { clinicalVisit } from '../lib/modelViews.js';
import { parseCsv } from '../lib/csv.js';

const KEY = '0b9f1c2e-5d4a-4f7e-9a3b-1c2d3e4f5a6b';
const AT = '2026-12-20T10:00:00.000Z';
const entry = (name, extra = {}) => ({ name, dosage: '1 tablet', frequency: 'q24h', route: 'oral', instructions: 'Synthetic fixture',
  prescribedBy: 'Dr. Priya Nair', ownerName: 'Owner One', prescribedAt: AT, location: 'Test Clinic', ...extra });
const correction = (fields) => ({ id: 'rxc-1', kind: 'void', index: 0, name: 'Carprofen', prescribedAt: AT, replacementIndex: null,
  reason: 'Entered on the wrong patient', prescribedBy: 'Dr. Priya Nair', signedOffBy: 'vet', correctedAt: '2026-12-21T09:00:00.000Z',
  controlledEntryId: null, ...fields });
const replacement = { name: 'Carprofen', dosage: '2 tablets', frequency: 'q24h', route: 'oral', instructions: 'Synthetic fixture' };

const expectError = (status, code) => (error) => error instanceof PrescriptionCorrectionError && error.status === status &&
  (!code || error.code === code) && error.expose === true;

// --- AC1: request validation ---------------------------------------------------------------------------------
test('unit AC1: a void needs a nonblank reason, the expected entry and an idempotency key', () => {
  const parsed = parseCorrectionRequest({ kind: 'void', reason: '  Entered on\u0007 the wrong patient ', expected: { name: 'Carprofen', prescribedAt: AT }, idempotencyKey: KEY });
  assert.deepEqual(parsed, { kind: 'void', reason: 'Entered on the wrong patient', expected: { name: 'Carprofen', prescribedAt: AT }, replacement: null, idempotencyKey: KEY });
  for (const reason of [undefined, '', '   ', '\u0007\u0008', 'x'.repeat(501), 42]) {
    assert.throws(() => parseCorrectionRequest({ kind: 'void', reason, expected: { name: 'Carprofen', prescribedAt: AT }, idempotencyKey: KEY }),
      expectError(400, 'CORRECTION_INVALID'), String(reason).slice(0, 20));
  }
});

test('unit AC1: malformed requests are refused before anything is read', () => {
  const base = { kind: 'void', reason: 'Duplicate entry', expected: { name: 'Carprofen', prescribedAt: AT }, idempotencyKey: KEY };
  for (const body of [
    null, [], 'void', { ...base, kind: 'delete' }, { ...base, expected: undefined }, { ...base, expected: { name: 'Carprofen' } },
    { ...base, idempotencyKey: undefined }, { ...base, idempotencyKey: 'has spaces' }, { ...base, extra: 1 },
    { ...base, replacement }, // a void never carries a replacement
    { ...base, kind: 'amend' }, // an amendment always does
    { ...base, kind: 'amend', replacement: { ...replacement, prescribedBy: 'Dr. Mateo Rivera' } }, // the prescriber is never chosen
    { ...base, kind: 'amend', replacement: { ...replacement, prescribedAt: AT } }, // server-set fields are refused, not ignored
    { ...base, kind: 'amend', replacement: { ...replacement, dosage: undefined } },
    { ...base, kind: 'amend', replacement: { ...replacement, quantityDispensed: 2 } }, // quantity pair (K1)
  ]) assert.throws(() => parseCorrectionRequest(body), expectError(400, 'CORRECTION_INVALID'), JSON.stringify(body)?.slice(0, 80));
  const amend = parseCorrectionRequest({ ...base, kind: 'amend', replacement });
  assert.deepEqual(amend.replacement, replacement);
});

// --- AC1: the original prescriber's own sign-off (#48), by stable identity, never by display name --------------
const clinic = { VET_CLINIC_ID: 'north' };
const nair = { id: 'v1', name: 'Dr. Priya Nair', staffId: 'vet' };
const rivera = { id: 'v2', name: 'Dr. Mateo Rivera', staffId: 'vet2' };
const vet = { type: 'staff', id: 'vet', clinicId: 'north', role: 'veterinarian' };
// New entries carry the roster id and the linked staff id the store set at save time (lib/prescriptions.js).
const saved = (extra = {}) => entry('Carprofen', { prescriberId: 'v1', prescriberStaffId: 'vet', ...extra });
const signOff = (override = {}) => correctionSignOff({ entry: saved(), vets: [nair, rivera], actor: vet, env: clinic, runner: {}, ...override });
const refusedWith = (status, code, reason) => (error) => expectError(status, code)(error) && error.reason === reason;

test('unit AC1: only the original prescriber, signed in as the staff account linked at save time, can sign off', () => {
  assert.deepEqual(signOff(), { prescribedBy: 'Dr. Priya Nair', prescriberId: 'v1', approvedBy: 'vet' });
  for (const [label, override, reason] of [
    ['a different veterinarian', { actor: { ...vet, id: 'vet2' } }, 'not_original_prescriber'],
    ['desk staff', { actor: { ...vet, role: 'staff' } }, 'not_original_prescriber'],
    ['another clinic', { actor: { ...vet, clinicId: 'south' } }, 'not_original_prescriber'],
    ['a machine client', { actor: { type: 'machine', id: 'integration', clinicId: 'north' } }, 'not_original_prescriber'],
    ['no clinic configured outside local development', { env: { VET_MODE: 'production' } }, 'not_original_prescriber'],
    ['a deactivated prescriber (not on the active roster)', { vets: [rivera] }, 'prescriber_inactive'],
  ]) assert.throws(() => signOff(override), refusedWith(403, 'CORRECTION_FORBIDDEN', reason), label);
});

test('unit AC1 (review): a renamed original prescriber still signs; a same-name vet with another id never can', () => {
  // rename: the roster id is the identity, so the current roster name is used for the replacement
  assert.deepEqual(signOff({ vets: [{ ...nair, name: 'Dr. Priya Nair-Okafor' }] }),
    { prescribedBy: 'Dr. Priya Nair-Okafor', prescriberId: 'v1', approvedBy: 'vet' });
  // the original was deactivated and a new vet reuses the display name: v9 is not v1
  const namesake = { id: 'v9', name: 'Dr. Priya Nair', staffId: 'vet9' };
  assert.throws(() => signOff({ vets: [namesake], actor: { ...vet, id: 'vet9' } }), refusedWith(403, 'CORRECTION_FORBIDDEN', 'prescriber_inactive'));
  // duplicate display names on the roster do not matter either way
  assert.deepEqual(signOff({ vets: [namesake, nair] }).prescriberId, 'v1');
  assert.throws(() => signOff({ vets: [namesake, nair], actor: { ...vet, id: 'vet9' } }), refusedWith(403, 'CORRECTION_FORBIDDEN', 'not_original_prescriber'));
  // reassignment: the v1 roster row is now linked to another staff account, so neither account can sign
  for (const id of ['vet', 'vet2']) {
    assert.throws(() => signOff({ vets: [{ ...nair, staffId: 'vet2' }], actor: { ...vet, id } }),
      refusedWith(409, 'CORRECTION_IDENTITY_UNVERIFIED', 'identity_mismatch'), id);
  }
});

test('unit AC1 (review): an older entry needs attributable save evidence that names the signer, or it is refused as ambiguous', () => {
  const legacy = entry('Carprofen'); // saved before #196: a display name only
  const evidence = { reviewerStaffId: 'vet' }; // the staff reviewer on the protected revision that added the entry
  const legacySignOff = (override = {}) => correctionSignOff({ entry: legacy, vets: [nair, rivera], actor: vet, env: clinic, runner: {}, evidence, ...override });
  assert.deepEqual(legacySignOff(), { prescribedBy: 'Dr. Priya Nair', prescriberId: 'v1', approvedBy: 'vet' });
  for (const [label, override, status, code, reason] of [
    ['no save evidence (legacy import, local development, unknown reviewer)', { evidence: null }, 409, 'CORRECTION_IDENTITY_UNVERIFIED', 'identity_missing'],
    ['no prescribedBy at all', { entry: { ...legacy, prescribedBy: undefined } }, 409, 'CORRECTION_IDENTITY_UNVERIFIED', 'identity_missing'],
    ['the reviewer was someone else', { evidence: { reviewerStaffId: 'vet2' } }, 409, 'CORRECTION_IDENTITY_UNVERIFIED', 'identity_mismatch'],
    ['the prescriber was renamed since (name and evidence disagree)', { vets: [{ ...nair, name: 'Dr. Priya Nair-Okafor' }] }, 409, 'CORRECTION_IDENTITY_UNVERIFIED', 'identity_mismatch'],
    ['a same-name vet now holds the name', { vets: [{ id: 'v9', name: 'Dr. Priya Nair', staffId: 'vet9' }] }, 409, 'CORRECTION_IDENTITY_UNVERIFIED', 'identity_mismatch'],
    ['two active roster rows share the name', { vets: [nair, { id: 'v9', name: 'Dr. Priya Nair', staffId: 'vet9' }] }, 409, 'CORRECTION_IDENTITY_UNVERIFIED', 'identity_mismatch'],
    ['the signer is not the reviewer', { actor: { ...vet, id: 'vet2' }, evidence: { reviewerStaffId: 'vet' } }, 403, 'CORRECTION_FORBIDDEN', 'not_original_prescriber'],
  ]) assert.throws(() => legacySignOff(override), refusedWith(status, code, reason), label);
});

test('unit AC1: an unreadable roster fails closed', () => {
  assert.throws(() => signOff({ vets: null }), expectError(503, 'CORRECTION_ROSTER_UNAVAILABLE'));
});

test('unit AC1: local development (no clinic, development mode) signs off as local-development, like #48', () => {
  assert.deepEqual(correctionSignOff({ entry: saved(), vets: [nair], actor: { type: 'anonymous' }, env: {}, runner: { NODE_TEST_CONTEXT: 'child' } }),
    { prescribedBy: 'Dr. Priya Nair', prescriberId: 'v1', approvedBy: 'local-development' });
});

test('unit AC1 (review): new prescription records carry the roster id and linked staff id; callers cannot inject them', () => {
  const [completed] = completePrescriptions(withoutServerFields([{ ...replacement, prescribedBy: 'dr. priya nair', prescriberId: 'v2', prescriberStaffId: 'vet2' }]), {
    patient: { owner: { name: 'Owner One' } }, assignedVeterinarian: null, vets: [nair, rivera], vetNames: [nair.name, rivera.name], location: 'Test Clinic', now: AT });
  assert.equal(completed.prescribedBy, 'Dr. Priya Nair');
  assert.equal(completed.prescriberId, 'v1');
  assert.equal(completed.prescriberStaffId, 'vet');
  // a pinned prescriber (the correction path) is chosen by id even when display names collide
  const namesake = { id: 'v9', name: 'Dr. Priya Nair', staffId: 'vet9' };
  const [pinned] = completePrescriptions([{ ...replacement }], { patient: { owner: { name: 'Owner One' } }, vets: [namesake, nair],
    vetNames: [namesake.name, nair.name], location: 'Test Clinic', now: AT, pinnedPrescriberId: 'v1' });
  assert.deepEqual([pinned.prescriberId, pinned.prescriberStaffId], ['v1', 'vet']);
  // without a pin, two roster rows with the same display name are ambiguous and refused
  assert.throws(() => completePrescriptions([{ ...replacement, prescribedBy: 'Dr. Priya Nair' }], { patient: { owner: { name: 'Owner One' } },
    vets: [namesake, nair], vetNames: [namesake.name, nair.name], location: 'Test Clinic', now: AT }), /more than one veterinarian/);
});

// --- AC2: target and state rules -------------------------------------------------------------------------------
test('unit AC2: the target must exist, match what the client saw, be a saved record and still be current', () => {
  const visit = { id: 'visit', medications: [entry('Carprofen'), { name: 'Legacy note only' }, entry('Maropitant')], prescriptionCorrections: [] };
  assert.equal(correctionTarget(visit, 0, { name: 'Carprofen', prescribedAt: AT }).name, 'Carprofen');
  assert.throws(() => correctionTarget(visit, 7, { name: 'Carprofen', prescribedAt: AT }), expectError(404, 'CORRECTION_NOT_FOUND'));
  assert.throws(() => correctionTarget(visit, -1, { name: 'Carprofen', prescribedAt: AT }), expectError(404, 'CORRECTION_NOT_FOUND'));
  assert.throws(() => correctionTarget(visit, 0, { name: 'Maropitant', prescribedAt: AT }), expectError(409, 'CORRECTION_STALE'));
  assert.throws(() => correctionTarget(visit, 0, { name: 'Carprofen', prescribedAt: '2026-12-20T10:00:00.001Z' }), expectError(409, 'CORRECTION_STALE'));
  assert.throws(() => correctionTarget(visit, 1, { name: 'Legacy note only', prescribedAt: AT }), expectError(409, 'CORRECTION_STALE'));
  assert.throws(() => correctionTarget({ ...visit, medications: [{ name: 'Old', prescribedBy: 'Dr. Priya Nair' }] }, 0, { name: 'Old', prescribedAt: AT }),
    expectError(409, 'CORRECTION_STALE'));
  const voided = { ...visit, prescriptionCorrections: [correction()] };
  assert.throws(() => correctionTarget(voided, 0, { name: 'Carprofen', prescribedAt: AT }), expectError(409, 'CORRECTION_ALREADY_CORRECTED'));
});

test('unit AC2: states link the original to its replacement; a replacement can itself be amended; legacy visits are all current', () => {
  assert.deepEqual(prescriptionStates({ id: 'legacy', medications: [{ name: 'Old' }, entry('Carprofen')] }).map((s) => s.state), ['current', 'current']);
  assert.deepEqual(prescriptionStates({ id: 'none' }), []);
  const amended = {
    id: 'visit',
    medications: [entry('Carprofen'), entry('Maropitant'), { ...entry('Carprofen', { dosage: '2 tablets', prescribedAt: '2026-12-21T09:00:00.000Z' }) },
      { ...entry('Carprofen', { dosage: '3 tablets', prescribedAt: '2026-12-22T09:00:00.000Z' }) }],
    prescriptionCorrections: [
      correction({ kind: 'amend', replacementIndex: 2, reason: 'Wrong dose recorded' }),
      correction({ id: 'rxc-2', index: 1, name: 'Maropitant' }),
      correction({ id: 'rxc-3', kind: 'amend', index: 2, prescribedAt: '2026-12-21T09:00:00.000Z', replacementIndex: 3, correctedAt: '2026-12-22T09:00:00.000Z' }),
    ],
  };
  const states = prescriptionStates(amended);
  assert.deepEqual(states.map((s) => s.state), ['superseded', 'voided', 'superseded', 'current']);
  assert.equal(states[0].replacedBy, 2);
  assert.equal(states[2].replaces, 0);
  assert.equal(states[2].replacedBy, 3);
  assert.equal(states[3].replaces, 2);
  assert.equal(states[1].correction.id, 'rxc-2');
  assert.deepEqual(currentMedications(amended).map((m) => m.dosage), ['3 tablets']);
  const lines = historyLines(amended, 0);
  assert.ok(lines.some((line) => /Superseded/.test(line) && /Wrong dose recorded/.test(line) && /entry 3/.test(line)), lines.join(' | '));
  assert.ok(historyLines(amended, 2).some((line) => /Replaces entry 1/.test(line)));
  assert.ok(historyLines(amended, 1).some((line) => /Voided/.test(line) && /Dr\. Priya Nair/.test(line)));
});

test('unit AC2/AC4: a correction whose target no longer matches its position is ignored for state and shown as an orphan', () => {
  // e.g. after a #53 forced removal shifted positions
  const visit = { id: 'visit', medications: [entry('Maropitant')], prescriptionCorrections: [correction()] };
  assert.deepEqual(prescriptionStates(visit).map((s) => s.state), ['current']);
  assert.deepEqual(orphanCorrections(visit).map((c) => c.id), ['rxc-1']);
});

// --- AC3: the controlled-substance correction row ----------------------------------------------------------------
const logRow = (fields) => ({ entry_id: 'e-1', visit_id: 'visit', patient_id: 'p1', drug_name: 'buprenorphine', fda_reference: null, schedule: 'III',
  quantity: 3, units: 'mL', prescribed_by: 'Dr. Priya Nair', dea_registration: 'AN1234563', prescribed_at: AT, approved_by: 'vet', event_id: 'ev-1', ...fields });
const chain = (rows) => {
  let prev = GENESIS_HASH;
  return rows.map((row, i) => { const full = { ...row, seq: i + 1, prev_hash: prev }; full.hash = controlledLogHash(prev, full); prev = full.hash; return full; });
};

test('unit AC3: correction rows have a linked, parseable entry id; other ids are not corrections', () => {
  assert.equal(correctionLogEntryId('void', 'e-1'), 'void:e-1');
  assert.deepEqual(parseCorrectionEntryId('amend:3f1c'), { kind: 'amend', correctsEntryId: '3f1c' });
  for (const id of ['3f1c', 'delete:3f1c', 'void:', null, undefined]) assert.equal(parseCorrectionEntryId(id), null);
});

test('unit AC3: the original row is the k-th matching non-correction row; a correction row copies it and chains', () => {
  const visit = { id: 'visit', medications: [entry('buprenorphine', { deaSchedule: 'III' }), entry('Carprofen'), entry('buprenorphine', { deaSchedule: 'III' })] };
  const rows = chain([logRow({ entry_id: 'e-1' }), logRow({ entry_id: 'e-other', visit_id: 'v-other' }), logRow({ entry_id: 'e-2' })]);
  assert.equal(findOriginalLogRow(rows, visit, 0).entry_id, 'e-1');
  assert.equal(findOriginalLogRow(rows, visit, 2).entry_id, 'e-2');
  assert.equal(findOriginalLogRow(rows, visit, 1), null);
  assert.equal(findOriginalLogRow(rows.slice(0, 1), visit, 2), null);
  const correctionRow = controlledCorrectionRow({ original: rows[0], kind: 'void', approvedBy: 'vet', eventId: 'ev-9', correctedAt: '2026-12-21T09:00:00.000Z' });
  assert.deepEqual(correctionRow, { ...logRow({ entry_id: 'void:e-1', approved_by: 'vet', event_id: 'ev-9', prescribed_at: '2026-12-21T09:00:00.000Z' }) });
  const withCorrection = chain([rows[0], rows[1], rows[2], correctionRow].map(({ seq: _s, prev_hash: _p, hash: _h, ...row }) => row));
  assert.deepEqual(withCorrection.slice(0, 3), rows, 'earlier rows are unchanged');
  assert.deepEqual(verifyControlledLogChain(withCorrection), { ok: true, count: 4 });
  // a later correction never matches as an original
  assert.equal(findOriginalLogRow([withCorrection[3]], visit, 0), null);
  assert.deepEqual(Object.fromEntries(controlledLogStatus(withCorrection)), { 'e-1': 'voided' });
  assert.deepEqual(Object.fromEntries(controlledLogStatus([logRow({ entry_id: 'amend:e-1' })])), { 'e-1': 'superseded' });
});

test('unit AC4: the CSV report carries correction, corrects_entry_id and status as trailing columns, escaped', () => {
  const rows = chain([logRow({ entry_id: 'e-1', drug_name: '=Ketamine' }), logRow({ entry_id: 'amend:e-1', drug_name: '=Ketamine' }), logRow({ entry_id: 'e-2' })]);
  const csv = controlledLogCsv(rows, { status: controlledLogStatus(rows) });
  assert.match(csv.split('\r\n')[0], /^"seq","prescribed_at","drug_name","schedule","quantity","units".*"hash","correction","corrects_entry_id","status"$/);
  const parsed = parseCsv(csv);
  assert.deepEqual(parsed.map((r) => [r.correction, r.corrects_entry_id, r.status]), [['', '', 'superseded'], ['amend', 'e-1', ''], ['', '', 'current']]);
  assert.equal(parsed[0].drug_name, "'=Ketamine");
});

// --- AC2: retention covers correction records --------------------------------------------------------------------
test('unit AC2: a revert or restore that drops a correction record counts as dropping a prescription record', () => {
  const before = { id: 'visit', patientId: 'p1', medications: [entry('Carprofen')], prescriptionCorrections: [correction()] };
  const after = { ...before, prescriptionCorrections: [] };
  const dropped = droppedPrescriptions([before], [after]);
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0].visitId, 'visit');
  assert.equal(dropped[0].kind, 'correction');
  assert.deepEqual(droppedPrescriptions([before], [before]), []);
  assert.equal(droppedPrescriptions([{ ...before, prescriptionCorrections: undefined }], [after]).length, 0, 'legacy visits are unaffected');
});

// --- AC4.c: readers that mean "current" -----------------------------------------------------------------------
test('unit AC4: the Rx context lists only current medications and the model view marks corrected entries', () => {
  const visit = { id: 'visit', patientId: 'p1', status: 'checked-in', medications: [entry('Carprofen'), entry('Maropitant')],
    prescriptionCorrections: [correction({ reason: 'secret reason text' })] };
  const context = clinicalContext({ species: 'dog' }, visit);
  assert.doesNotMatch(context.currentMedications, /Carprofen/);
  assert.match(context.currentMedications, /Maropitant/);
  const view = clinicalVisit(visit);
  assert.equal(view.medications[0].status, 'voided');
  assert.equal(view.medications[1].status, undefined);
  assert.doesNotMatch(JSON.stringify(view), /secret reason text|prescriptionCorrections/);
});

test('unit AC1 (review): save evidence comes from the change that added the position; absent, foreign or unattributable gives none', () => {
  const older = entry('Carprofen');
  const added = (reviewer, after = [older]) => ({ kind: 'change', entry: { recordId: 'visit', before: { medications: [] }, after: { medications: after }, ...(reviewer ? { reviewer } : {}) } });
  const edit = { kind: 'change', entry: { recordId: 'visit', before: { medications: [older] }, after: { medications: [older] }, reviewer: { type: 'staff', id: 'vet2' } } };
  assert.deepEqual(saveEvidence([added({ type: 'staff', id: 'vet' }), edit], 'visit', 0, older), { reviewerStaffId: 'vet' });
  assert.equal(saveEvidence([edit], 'visit', 0, older), undefined, 'not in this page: the store reads the next one');
  assert.equal(saveEvidence([added(null)], 'visit', 0, older), null, 'no staff reviewer (local development or an import)');
  assert.equal(saveEvidence([added({ type: 'system', id: 'importer' })], 'visit', 0, older), null);
  assert.equal(saveEvidence([added({ type: 'staff', id: 'vet' }, [{ ...older, prescribedBy: 'Dr. Mateo Rivera' }])], 'visit', 0, older), null, 'a different entry was added there');
});

test('unit AC4: the page copy of the shared history module is byte-identical to the server one', async () => {
  const { readFile } = await import('node:fs/promises');
  const [server, page] = await Promise.all(['../lib/prescriptionHistory.js', '../public/prescriptionHistory.js'].map((file) => readFile(new URL(file, import.meta.url), 'utf8')));
  assert.equal(page, server, 'edit lib/prescriptionHistory.js and copy it to public/prescriptionHistory.js');
  assert.doesNotMatch(server, /^import /m, 'browser-safe: no imports');
});
