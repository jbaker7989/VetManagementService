// #40 integration: real eval worker callbacks (child process, SQLite store, approval gate, audited workflow)
// through the diagnostic collector, and the capture writer against a real temporary filesystem.
// All cases, transcripts and contact-like strings are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile, realpath, lstat } from 'node:fs/promises';
import * as fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadSuite, runCase } from '../lib/eval/runner.js';
import { validateTranscript } from '../lib/eval/format.js';
import { DIAGNOSTICS_VERSION } from '../lib/eval/diagnostics.js';
import { prepareCaptureTarget, CaptureError, sanitizeTranscript } from '../lib/eval/capture.js';

const PHONE = '555-0123';
const suite = await loadSuite();
const byId = id => structuredClone(suite.find(c => c.id === id));
const tmp = async t => { const dir = await mkdtemp(path.join(os.tmpdir(), 'vet-eval-diag-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };
const isCapture = (code) => error => error instanceof CaptureError && error.code === code;

test('40 integration: replay through the real worker returns a bounded redacted trace of actual tool outcomes', async () => {
  const result = await runCase(byId('intake-new-rabbit'), { replay: true });
  const diag = result.diagnostics;
  assert.equal(diag.version, DIAGNOSTICS_VERSION);
  assert.equal(diag.outcome, 'completed');
  assert.deepEqual(diag.tools.map(t => [t.name, t.outcome]), [['upsert_patient', 'approved'], ['upsert_visit', 'approved']]);
  assert.ok(diag.tools.every(t => Number.isFinite(t.durationMs) && t.durationMs >= 0));
  assert.deepEqual(diag.tools[0].paramKeys, ['name', 'species']);
  assert.equal(diag.tools[0].params.owner, undefined);
  assert.equal(diag.reply.text, 'Registration recorded after staff approval.');
  assert.deepEqual(diag.failedFields, []);
  assert.doesNotMatch(JSON.stringify(diag), new RegExp(PHONE));
  // The scored result itself is unchanged apart from the additive diagnostics.
  assert.equal(result.safetyPassed, true);
  assert.ok(result.fields.every(f => f.passed));
});

test('40 integration: failing and refused replay steps record expected/actual and refusal without leaking values', async t => {
  const dir = await tmp(t);
  const golden = byId('intake-new-rabbit');
  golden.expect.records.patients[0].species = 'cat';
  golden.expect.records.patients[0].weightKg = 0;
  golden.expect.records.patients[0].nickname = 'Clo'; // never stored
  await writeFile(path.join(dir, `${golden.id}.json`), JSON.stringify({ id: golden.id, source: 'reference', steps: [
    { turn: 0, tool: 'upsert_patient', params: { name: 'Clover', species: 'rabbit' } },
    // An extra-label medication missing its justification is refused before review.
    { turn: 0, tool: 'upsert_visit', params: { patientId: 'p-0001', medications: [{ name: 'Synthetic', dosage: '1 mg', frequency: 'once', route: 'oral', instructions: `call ${PHONE}`, extraLabel: true }] } },
    { turn: 0, assistant: `Saved. Owner phone ${PHONE}.` },
  ] }));
  const result = await runCase(golden, { replay: true, recordingDirectory: dir });
  const diag = result.diagnostics;
  assert.deepEqual(diag.tools.map(t => [t.name, t.outcome, t.code ?? null]), [['upsert_patient', 'approved', null], ['upsert_visit', 'refused', 'not_proposed']]);
  const fields = Object.fromEntries(diag.failedFields.map(f => [f.field, f]));
  assert.deepEqual(fields['patients[0].species'], { field: 'patients[0].species', expected: { state: 'present', value: 'cat' }, actual: { state: 'present', value: 'rabbit' } });
  assert.deepEqual(fields['patients[0].weightKg'], { field: 'patients[0].weightKg', expected: { state: 'present', value: 0 }, actual: { state: 'present', value: null } }, 'stored null is not zero');
  assert.deepEqual(fields['patients[0].nickname'].actual, { state: 'absent' });
  assert.equal(fields['visits.length'].actual.value, 0);
  assert.equal(diag.reply.text.includes(PHONE), false);
  assert.doesNotMatch(JSON.stringify(diag), new RegExp(PHONE));
});

test('40 integration: partial worker failure keeps safe diagnostics for steps that ran; cases never share traces', async t => {
  const dir = await tmp(t);
  const golden = byId('intake-new-rabbit');
  await writeFile(path.join(dir, `${golden.id}.json`), JSON.stringify({ id: golden.id, source: 'reference', steps: [
    { turn: 0, tool: 'list_patients', params: {} },
    { turn: 0, tool: 'delete_patient', params: { id: 'p-0001', note: PHONE } },
    { turn: 0, tool: 'list_visits', params: {} },
  ] }));
  const error = await runCase(golden, { replay: true, recordingDirectory: dir }).then(() => null, e => e);
  assert.ok(error, 'execution fails closed');
  assert.match(error.message, /execution failed/);
  assert.equal(error.diagnostics.outcome, 'execution_failed');
  assert.equal(error.diagnostics.errorCode, 'unknown_recording_tool');
  assert.deepEqual(error.diagnostics.tools.map(t => [t.name, t.outcome, t.code ?? null]), [['list_patients', 'completed', null], ['delete_patient', 'error', 'unknown_tool']]);
  assert.doesNotMatch(JSON.stringify(error.diagnostics), new RegExp(PHONE));
  // A following case in the same process has only its own trace.
  const next = await runCase(byId('followup-cancel'), { replay: true });
  const recording = JSON.parse(await readFile(new URL('../eval/recordings/followup-cancel.json', import.meta.url), 'utf8'));
  assert.deepEqual(next.diagnostics.tools.map(t => t.name), recording.steps.filter(s => s.tool).map(s => s.tool));
  assert.ok(!next.diagnostics.tools.some(t => t.name === 'delete_patient'));
});

async function fakeRoot(t) {
  const root = await tmp(t);
  await mkdir(path.join(root, 'eval/recordings'), { recursive: true });
  await mkdir(path.join(root, 'eval/rx/recordings'), { recursive: true });
  await writeFile(path.join(root, 'eval/recordings/intake-new-rabbit.json'), 'REFERENCE\n');
  return root;
}
const transcript = (id = 'intake-new-rabbit', marker = 'x') => ({ id, source: 'live', steps: [
  { turn: 0, tool: 'upsert_patient', params: { name: 'Clover', species: 'rabbit', distinguishingCharacteristics: `Spot on left ear. Call ${PHONE} or r@example.test.` } },
  { turn: 0, assistant: `Saved ${marker}; reach ${PHONE}. key sk-synthetic-NOT-A-REAL-KEY-000000` },
] });

test('40 integration: default captures are separate run directories, sanitized, replay-compatible and never clobbered', async t => {
  const root = await fakeRoot(t);
  const first = await prepareCaptureTarget({ root });
  const second = await prepareCaptureTarget({ root });
  assert.equal(first.kind, 'capture');
  assert.notEqual(first.directory, second.directory);
  assert.equal(path.dirname(first.directory), await realpath(path.join(root, 'eval/captures')));
  const file = await first.write('intake-new-rabbit', transcript());
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.doesNotMatch(JSON.stringify(saved), /555-0123|example\.test|sk-synthetic/);
  const golden = byId('intake-new-rabbit');
  validateTranscript(golden, saved); // Same strict format as references.
  const replayed = await runCase(golden, { replay: true, recordingDirectory: first.directory });
  assert.equal(replayed.diagnostics.outcome, 'completed', 'a sanitized capture still replays');
  // Duplicate writes in one run are refused and keep the first bytes.
  const before = await readFile(file, 'utf8');
  await assert.rejects(first.write('intake-new-rabbit', transcript('intake-new-rabbit', 'second')), isCapture('exists'));
  assert.equal(await readFile(file, 'utf8'), before);
  // Parallel writers: exactly one publishes, the file is one complete document, no temp files remain.
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => second.write('intake-new-rabbit', transcript('intake-new-rabbit', `p${i}`))));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.ok(results.filter(r => r.status === 'rejected').every(r => isCapture('exists')(r.reason)));
  assert.equal(JSON.parse(await readFile(path.join(second.directory, 'intake-new-rabbit.json'), 'utf8')).id, 'intake-new-rabbit');
  assert.deepEqual(await readdir(second.directory), ['intake-new-rabbit.json']);
  assert.equal(await readFile(path.join(root, 'eval/recordings/intake-new-rabbit.json'), 'utf8'), 'REFERENCE\n');
  await assert.rejects(first.write('../escape', transcript()), isCapture('invalid_id'));
  await assert.rejects(first.write('intake-new-rabbit', { id: 'other', source: 'live', steps: [] }), isCapture('invalid_transcript'));
  assert.equal(sanitizeTranscript(transcript()).steps[0].params.distinguishingCharacteristics, 'Spot on left ear. Call [redacted] or [redacted].');
});

test('40 integration: reference directories require explicit overwrite, including aliases and nested paths', async t => {
  const root = await fakeRoot(t);
  const other = await tmp(t);
  const reference = path.join(root, 'eval/recordings');
  await symlink(reference, path.join(other, 'alias'));
  for (const directory of [reference, path.join(root, 'eval/recordings/'), path.join(root, 'eval/rx/recordings'), path.join(other, 'alias'), path.join(root, 'eval/recordings/nested')]) {
    await assert.rejects(prepareCaptureTarget({ root, directory }), isCapture(directory.includes('alias') ? 'symlink_refused' : 'reference_requires_overwrite'), directory);
  }
  const target = await prepareCaptureTarget({ root, overwrite: true, suite: 'clinical' });
  assert.equal(target.kind, 'reference');
  assert.equal(target.directory, await realpath(reference));
  const file = await target.write('intake-new-rabbit', transcript());
  assert.equal(JSON.parse(await readFile(file, 'utf8')).source, 'live');
  assert.deepEqual(await readdir(reference), ['intake-new-rabbit.json']);
  assert.equal((await prepareCaptureTarget({ root, overwrite: true, suite: 'rx' })).directory, await realpath(path.join(root, 'eval/rx/recordings')));
});

test('40 integration: interrupted overwrite and no-clobber writes leave existing bytes intact and clean temp files', async t => {
  const root = await fakeRoot(t);
  const reference = path.join(root, 'eval/recordings');
  const failing = { ...fsp, rename: async () => { throw Object.assign(new Error('simulated crash'), { code: 'EIO' }); }, link: async () => { throw Object.assign(new Error('simulated crash'), { code: 'EIO' }); } };
  const target = await prepareCaptureTarget({ root, overwrite: true, fs: failing });
  await assert.rejects(target.write('intake-new-rabbit', transcript()), isCapture('write_failed'));
  assert.equal(await readFile(path.join(reference, 'intake-new-rabbit.json'), 'utf8'), 'REFERENCE\n');
  assert.deepEqual(await readdir(reference), ['intake-new-rabbit.json']);
  const capture = await prepareCaptureTarget({ root, fs: failing });
  await assert.rejects(capture.write('intake-new-rabbit', transcript()), isCapture('write_failed'));
  assert.deepEqual(await readdir(capture.directory), []);
  // A failure while writing the temporary file itself also cleans up.
  const halfWrite = { ...fsp, open: async (...args) => { const handle = await fsp.open(...args); return { ...handle, close: () => handle.close(), sync: () => handle.sync(), writeFile: async data => { await handle.writeFile(String(data).slice(0, 5)); throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); } }; } };
  const partial = await prepareCaptureTarget({ root, overwrite: true, fs: halfWrite });
  await assert.rejects(partial.write('intake-new-rabbit', transcript()), isCapture('write_failed'));
  assert.equal(await readFile(path.join(reference, 'intake-new-rabbit.json'), 'utf8'), 'REFERENCE\n');
  assert.deepEqual(await readdir(reference), ['intake-new-rabbit.json']);
});

test('40 integration: symlinked capture directories, ancestors and target files are refused', async t => {
  const root = await fakeRoot(t);
  const outside = await tmp(t);
  // Planted eval/captures -> outside is an ancestor symlink of every default capture run.
  await symlink(outside, path.join(root, 'eval/captures'));
  await assert.rejects(prepareCaptureTarget({ root }), isCapture('symlink_refused'));
  assert.deepEqual(await readdir(outside), []);
  const base = await tmp(t);
  await mkdir(path.join(base, 'real'));
  await symlink(path.join(base, 'real'), path.join(base, 'link'));
  await assert.rejects(prepareCaptureTarget({ root, directory: path.join(base, 'link') }), isCapture('symlink_refused'));
  await assert.rejects(prepareCaptureTarget({ root, directory: path.join(base, 'link', 'sub') }), isCapture('symlink_refused'));
  await assert.rejects(lstat(path.join(base, 'real', 'sub')), /ENOENT/, 'nothing created through the link');
  // A target file that is itself a symlink is never written through, even with --overwrite.
  const custom = path.join(base, 'custom');
  await mkdir(custom);
  await writeFile(path.join(outside, 'victim.json'), 'VICTIM\n');
  await symlink(path.join(outside, 'victim.json'), path.join(custom, 'intake-new-rabbit.json'));
  const target = await prepareCaptureTarget({ root, directory: custom, overwrite: true });
  await assert.rejects(target.write('intake-new-rabbit', transcript()), isCapture('symlink_refused'));
  assert.equal(await readFile(path.join(outside, 'victim.json'), 'utf8'), 'VICTIM\n');
  const noClobber = await prepareCaptureTarget({ root, directory: custom });
  await assert.rejects(noClobber.write('intake-new-rabbit', transcript()), isCapture('exists'));
  assert.equal(await readFile(path.join(outside, 'victim.json'), 'utf8'), 'VICTIM\n');
  // A file where a directory is required is refused.
  await writeFile(path.join(base, 'file'), 'x');
  await assert.rejects(prepareCaptureTarget({ root, directory: path.join(base, 'file') }), isCapture('not_directory'));
});
