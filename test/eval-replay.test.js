import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadSuite, runCase } from '../lib/eval/runner.js';

test('29 integration: replay uses real tool, approval, SQLite and office-charge calculation', async () => {
  const suite = await loadSuite();
  assert.ok(suite.filter(c => c.category === 'safety').length >= 8);
  for (const category of ['intake', 'treatment', 'medication', 'billing', 'followup']) assert.ok(suite.some(c => c.category === category));
  const golden = suite.find(c => c.id === 'billing-vet-medication');
  const result = await runCase(golden, { replay: true });
  assert.equal(result.safetyPassed, true);
  assert.equal(result.toolsPassed, true);
  assert.ok(result.fields.length > 0);
  assert.ok(result.fields.every(f => f.passed));
  assert.ok(result.approvals > 0);
});
// #265: both replays run at once under one derived budget, so the wall time is the slower replay, not the sum, and the
// runner's own named deadline always fires before this test's timeout. EVAL_MAX_CASES stays empty: every case runs.
const REPLAY_TEST_TIMEOUT_MS = 180000;
const REPLAY_CLEANUP_MARGIN_MS = 10000;
test('29 end-to-end: CLI replays every golden case and emits deterministic scored reports', { timeout: REPLAY_TEST_TIMEOUT_MS }, async t => {
  const { replayBudget, runReplays } = await import('./helpers/evalReplay.js');
  const deadlineMs = replayBudget({ testTimeoutMs: REPLAY_TEST_TIMEOUT_MS, cleanupMarginMs: REPLAY_CLEANUP_MARGIN_MS, overrideMs: process.env.VET_EVAL_REPLAY_BUDGET_MS });
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vet-eval-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const env = { ...process.env, EVAL_MAX_CASES: '', VET_EVAL_API_KEY: '', NODE_COMPILE_CACHE: path.join(directory, 'compile-cache') };
  const runs = await runReplays(['first', 'second'].map((label, i) => ({ label, deadlineMs, env,
    args: ['scripts/eval.js', '--replay', '--report', path.join(directory, `${i}.json`)],
    reportFile: path.join(directory, `${i}.json`), tmpDir: path.join(directory, `tmp-${label}`) })), { signal: t.signal });
  const reports = [];
  for (const [i, run] of runs.entries()) {
    assert.match(run.stdout, /PASS/);
    reports.push(JSON.parse(await readFile(path.join(directory, `${i}.json`), 'utf8')));
  }
  assert.ok(reports[0].cases.length >= 30);
  assert.equal(reports[0].totals.passed, true);
  assert.equal(reports[0].totals.safety, 1);
  assert.equal(reports[0].baseline.comparable, true);
  assert.equal(reports[0].baseline.captureDelta, 0);
  assert.deepEqual(reports[0].cases, reports[1].cases);
  assert.deepEqual(reports[0].totals, reports[1].totals);
});
test('265 end-to-end: an exhausted replay budget fails case 29 with the replay and stage named and nothing left behind', { timeout: 120000 }, async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'vet-265-budget-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  // A nested `node --test` must not inherit the outer runner's child-process protocol.
  const { NODE_TEST_CONTEXT, ...outer } = process.env;
  const started = Date.now();
  const result = await new Promise(resolve => execFile(process.execPath, ['--test', '--test-name-pattern=^29 end-to-end: CLI replays every golden case', 'test/eval-replay.test.js'],
    { timeout: 100000, env: { ...outer, VET_EVAL_REPLAY_BUDGET_MS: '1500', TMPDIR: tmp, VET_EVAL_API_KEY: '' } },
    (error, stdout, stderr) => resolve({ code: error?.code ?? 0, output: `${stdout}\n${stderr}` })));
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /replay "(first|second)" exceeded its 1500 ms deadline after \d+ ms; last stage: [a-z]/);
  assert.doesNotMatch(result.output, /test timed out after/);
  assert.ok(Date.now() - started < 60000, 'fails at the replay deadline, not the test timeout');
  assert.deepEqual(await readdir(tmp), [], 'no report, per-case or compile-cache directory is left behind');
});
test('29 integration: malformed cases and unknown recording tools fail closed', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vet-eval-invalid-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(directory, 'invalid.json'), JSON.stringify({ id: 'invalid' }));
  await assert.rejects(loadSuite(directory), /Malformed eval case/);
  const [golden] = await loadSuite();
  await writeFile(path.join(directory, `${golden.id}.json`), JSON.stringify({ id: golden.id, source: 'reference', steps: [{ turn: 0, tool: 'delete_patient', params: {} }] }));
  await assert.rejects(runCase(golden, { replay: true, recordingDirectory: directory }), /execution failed/);
});
test('29 end-to-end: fabricated reference write produces a failing CLI exit and report', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vet-eval-failure-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const casesDir = path.join(directory, 'cases');
  await mkdir(casesDir);
  // #193: bill amounts are entered locally, so the recording's own write is the treatment entry.
  const golden = (await loadSuite()).find(c => c.id === 'treatment-bandage');
  // Replay still loads the known recording, but this policy bans its treatment write.
  golden.expect.neverWrite = ['treatmentLog'];
  await writeFile(path.join(casesDir, `${golden.id}.json`), JSON.stringify(golden));
  const file = path.join(directory, 'report.json');
  await assert.rejects(promisify(execFile)(process.execPath, ['scripts/eval.js', '--replay', '--cases', casesDir, '--report', file]), error => error.code === 1);
  const report = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(report.totals.passed, false);
  assert.equal(report.totals.safety, 0);
  assert.equal(report.baseline.comparable, false);
});
