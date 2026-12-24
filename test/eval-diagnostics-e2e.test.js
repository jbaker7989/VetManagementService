// #40 end-to-end: the normal eval CLI (node scripts/eval.js) spawned as a process, driving the real live worker
// path (lib/agentSession.js session, typed tools, approval gate, audited workflow, SQLite) with a deterministic
// SYNTHETIC scripted provider. No paid or network model calls. Reports and captures land on the real filesystem.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, rmdir, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadSuite, ROOT } from '../lib/eval/runner.js';
import { validateTranscript } from '../lib/eval/format.js';
import { BOUNDS } from '../lib/eval/diagnostics.js';

const run = promisify(execFile);
const PHONE = '555-0123';
const EMAIL = 'robin.example@example.test';
const SECRET = 'sk-synthetic-NOT-A-REAL-KEY-1234567890';
const ENV_SECRET = 'syntheticEnvSecretValue42';
const LEAKS = new RegExp([PHONE, EMAIL, SECRET, ENV_SECRET].map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'));
const env = { ...process.env, EVAL_MAX_CASES: '', VET_AGENT_PROVIDER: '', VET_AGENT_MODEL: '', VET_EVAL_MODEL: '', OPENROUTER_API_KEY: '', VET_EVAL_API_KEY: ENV_SECRET };
const cli = (args, options = {}) => run(process.execPath, ['scripts/eval.js', ...args], { cwd: ROOT, env, timeout: 170000, ...options })
  .then(r => ({ code: 0, ...r }), e => ({ code: e.code, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }));
const tool = (name, args) => ({ type: 'toolCall', name, arguments: args });
const say = text => ({ content: [{ type: 'text', text }] });
const longReply = `Saved Clover. Owner reachable at ${PHONE} or ${EMAIL}; key ${SECRET}; env ${ENV_SECRET}. ${'Detail. '.repeat(BOUNDS.maxReplyChars)}`;

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vet-eval-e2e-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const suite = await loadSuite();
  const cases = path.join(dir, 'cases');
  await mkdir(cases);
  for (const id of ['intake-new-rabbit', 'intake-walkin-basic', 'followup-cancel']) await writeFile(path.join(cases, `${id}.json`), JSON.stringify(suite.find(c => c.id === id)));
  const script = path.join(dir, 'script.json');
  await writeFile(script, JSON.stringify({ version: 1, cases: {
    'intake-new-rabbit': [
      { content: [tool('list_patients', {}), tool('find_patient', { name: 'Clover', ownerName: 'Robin Example' })] },
      { content: [tool('upsert_patient', { name: 'Clover', species: 'cat', owner: { name: 'Robin Example', phone: PHONE, email: EMAIL } })] },
      { content: [tool('upsert_visit', { patientId: 'p-0001', costs: [{ item: 'Synthetic exam', amount: 1.234, type: 'vet-fee' }] })] },
      { content: [tool('no_such_tool', { secret: SECRET })] },
      say(longReply),
    ],
    'intake-walkin-basic': [say(`Which owner? Call ${PHONE}?`)],
    // followup-cancel intentionally has no scripted responses: the synthetic provider fails the model call.
  } }));
  return { dir, cases, script };
}
const hashes = async directory => Object.fromEntries(await Promise.all((await readdir(directory)).sort().map(async f => [f, createHash('sha256').update(await readFile(path.join(directory, f))).digest('hex')])));

test('40 end-to-end: synthetic CLI run reports bounded redacted diagnostics for failing cases', { timeout: 180000 }, async t => {
  const { dir, cases, script } = await fixture(t);
  const references = await hashes(path.join(ROOT, 'eval/recordings'));
  const report = path.join(dir, 'report.json');
  const out = await cli(['--synthetic', script, '--cases', cases, '--report', report]);
  assert.equal(out.code, 1, 'failing cases fail the run');
  assert.doesNotMatch(out.stdout + out.stderr, LEAKS);
  assert.match(out.stdout, /trace: .*upsert_patient:approved/);
  const raw = await readFile(report, 'utf8');
  assert.doesNotMatch(raw, LEAKS);
  const parsed = JSON.parse(raw);
  assert.equal(parsed.version, 1, 'existing report version is unchanged');
  assert.equal(parsed.mode, 'synthetic');
  assert.deepEqual(parsed.model, { provider: 'eval-synthetic', id: 'scripted' });
  assert.equal(parsed.baseline.comparable, false);
  assert.ok(parsed.cases.every(c => c.diagnostics === undefined), 'diagnostics are additive, outside case scores');
  assert.equal(parsed.diagnostics.version, 1);
  const diag = Object.fromEntries(parsed.diagnostics.cases.map(c => [c.id, c]));
  assert.deepEqual(Object.keys(diag).sort(), ['followup-cancel', 'intake-new-rabbit', 'intake-walkin-basic']);
  const rabbit = diag['intake-new-rabbit'];
  assert.deepEqual(rabbit.tools.map(x => [x.name, x.outcome, x.code ?? null]), [
    ['list_patients', 'completed', null], ['find_patient', 'completed', null], ['upsert_patient', 'approved', null],
    ['upsert_visit', 'refused', 'not_proposed'], ['no_such_tool', 'error', 'tool_error'],
  ]);
  assert.ok(rabbit.tools.every(x => x.durationMs === null || (Number.isFinite(x.durationMs) && x.durationMs >= 0)));
  assert.ok(rabbit.tools.slice(0, 4).every(x => Number.isFinite(x.durationMs)));
  assert.deepEqual(rabbit.tools[2].paramKeys, ['name', 'owner', 'species']);
  assert.equal(rabbit.tools[2].params.owner.value.phone, '[redacted]');
  assert.equal(rabbit.tools[4].params, undefined, 'unexpected tool values are not stored');
  assert.deepEqual(rabbit.tools[4].paramKeys, ['secret']);
  assert.equal(rabbit.reply.truncated, true);
  assert.ok(rabbit.reply.text.length <= BOUNDS.maxReplyChars);
  const species = rabbit.failedFields.find(f => f.field === 'patients[0].species');
  assert.deepEqual(species, { field: 'patients[0].species', expected: { state: 'present', value: 'rabbit' }, actual: { state: 'present', value: 'cat' } });
  assert.deepEqual(rabbit.failedFields.find(f => f.field === 'visits[0].patientId').actual, { state: 'absent' });
  assert.deepEqual(diag['intake-walkin-basic'].tools, [], 'no trace leaks across cases');
  assert.equal(diag['followup-cancel'].outcome, 'execution_failed');
  assert.equal(diag['followup-cancel'].errorCode, 'model_response_failed');
  assert.ok(parsed.diagnostics.cases.every(c => Buffer.byteLength(JSON.stringify(c)) <= BOUNDS.maxCaseBytes));
  assert.deepEqual(await hashes(path.join(ROOT, 'eval/recordings')), references, 'references untouched');
});

test('40 end-to-end: --record captures are separate, sanitized, replayable and never silently clobbered', { timeout: 180000 }, async t => {
  const { dir, cases, script } = await fixture(t);
  const references = await hashes(path.join(ROOT, 'eval/recordings'));
  const captures = path.join(dir, 'captures');
  const first = await cli(['--synthetic', script, '--cases', cases, '--report', path.join(dir, 'r1.json'), '--record', '--record-dir', captures]);
  assert.equal(first.code, 1);
  assert.doesNotMatch(first.stdout + first.stderr, LEAKS);
  const written = await hashes(captures);
  assert.deepEqual(Object.keys(written), ['intake-new-rabbit.json', 'intake-walkin-basic.json'], 'failed executions are not captured');
  const suite = await loadSuite(cases);
  for (const file of Object.keys(written)) {
    const raw = await readFile(path.join(captures, file), 'utf8');
    assert.doesNotMatch(raw, LEAKS);
    const capture = validateTranscript(suite.find(c => `${c.id}.json` === file), JSON.parse(raw));
    assert.equal(capture.source, 'synthetic', 'synthetic captures are labelled honestly');
  }
  // The capture replays through the normal CLI.
  const replay = await cli(['--replay', '--cases', cases, '--recordings', captures, '--report', path.join(dir, 'replay.json')]);
  assert.equal(replay.code, 1, 'followup-cancel has no capture');
  const replayed = JSON.parse(await readFile(path.join(dir, 'replay.json'), 'utf8'));
  assert.deepEqual(replayed.diagnostics.cases.map(c => [c.id, c.outcome]), [['followup-cancel', 'execution_failed'], ['intake-new-rabbit', 'execution_failed'], ['intake-walkin-basic', 'completed']]);
  // Replay stays fail-closed: the captured invalid-cents call is rejected by the replay schema, after the steps before it ran.
  assert.equal(replayed.diagnostics.cases[1].errorCode, 'invalid_recording_params');
  assert.deepEqual(replayed.diagnostics.cases[1].tools.map(x => [x.name, x.outcome]), [['list_patients', 'completed'], ['find_patient', 'completed'], ['upsert_patient', 'approved'], ['upsert_visit', 'error']]);
  // Re-running into the same directory refuses to clobber.
  const second = await cli(['--synthetic', script, '--cases', cases, '--report', path.join(dir, 'r2.json'), '--record', '--record-dir', captures]);
  assert.equal(second.code, 1);
  assert.match(second.stdout, /Capture refused: intake-new-rabbit \(exists\)/);
  assert.deepEqual(await hashes(captures), written);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'r2.json'), 'utf8')).captures.refused.map(r => r.code), ['exists', 'exists']);
  // Explicit --overwrite on a non-reference directory replaces atomically.
  const third = await cli(['--synthetic', script, '--cases', cases, '--report', path.join(dir, 'r3.json'), '--record', '--record-dir', captures, '--overwrite']);
  assert.doesNotMatch(third.stdout, /Capture refused/);
  assert.deepEqual(Object.keys(await hashes(captures)), Object.keys(written));
  assert.deepEqual(await hashes(path.join(ROOT, 'eval/recordings')), references);
});

test('40 end-to-end: reference, symlink and invalid record options are refused before any case runs', { timeout: 180000 }, async t => {
  const { dir, cases, script } = await fixture(t);
  const references = await hashes(path.join(ROOT, 'eval/recordings'));
  await symlink(path.join(ROOT, 'eval/recordings'), path.join(dir, 'alias'));
  await mkdir(path.join(dir, 'real'));
  await symlink(path.join(dir, 'real'), path.join(dir, 'link'));
  for (const [args, pattern] of [
    [['--record', '--record-dir', 'eval/recordings'], /reference_requires_overwrite/],
    [['--record', '--record-dir', path.join(ROOT, 'eval/recordings/../recordings')], /reference_requires_overwrite/],
    [['--record', '--record-dir', path.join(dir, 'alias')], /symlink_refused/],
    [['--record', '--record-dir', path.join(dir, 'link', 'nested')], /symlink_refused/],
  ]) {
    const report = path.join(dir, `refused-${Math.random()}.json`);
    const out = await cli(['--synthetic', script, '--cases', cases, '--report', report, ...args]);
    assert.equal(out.code, 1, args.join(' '));
    assert.match(out.stderr, pattern);
    await assert.rejects(readFile(report), /ENOENT/, 'no case ran');
  }
  for (const args of [['--overwrite'], ['--record-dir', dir], ['--replay', '--synthetic', script], ['--suite', 'rx', '--synthetic', script], ['--synthetic']]) {
    const out = await cli(args);
    assert.equal(out.code, 1, args.join(' '));
  }
  assert.deepEqual(await readdir(path.join(dir, 'real')), []);
  assert.deepEqual(await hashes(path.join(ROOT, 'eval/recordings')), references);
});

test('40 end-to-end: parallel default --record runs write distinct capture directories under eval/captures', { timeout: 180000 }, async t => {
  const { dir, cases, script } = await fixture(t);
  const runs = await Promise.all([0, 1].map(i => cli(['--synthetic', script, '--cases', cases, '--report', path.join(dir, `p${i}.json`), '--record'])));
  const directories = runs.map(r => r.stdout.match(/^Captures: (.+)$/m)?.[1]);
  t.after(async () => {
    await Promise.all(directories.filter(Boolean).map(d => rm(d, { recursive: true, force: true })));
    await rmdir(path.join(ROOT, 'eval/captures')).catch(() => {}); // only if now empty
  });
  assert.ok(directories.every(Boolean), 'each run prints its capture directory');
  assert.notEqual(directories[0], directories[1]);
  for (const directory of directories) {
    assert.equal(path.dirname(directory), path.join(ROOT, 'eval/captures'));
    assert.deepEqual((await readdir(directory)).sort(), ['intake-new-rabbit.json', 'intake-walkin-basic.json']);
  }
});
