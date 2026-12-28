// #265: stage timings for the eval replay and the bounded, named replay runner used by test/eval-replay.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createTimings, formatTiming, parseTimings, describeStage, TIMING_STAGES } from '../lib/eval/timings.js';
import { replayBudget, runReplay, ReplayError } from './helpers/evalReplay.js';

const exists = file => access(file).then(() => true, () => false);
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('265 unit: timing lines keep only the allowlisted stage and numeric fields', () => {
  const line = formatTiming({ stage: 'case', index: 3, of: 36, ms: 412.7, elapsedMs: 5000.2, seedMs: 4, workerMs: 400, workerLoadMs: 301,
    id: 'billing-vet-medication', patient: 'Rex', note: 'secret' });
  assert.ok(line.endsWith('\n'));
  const parsed = JSON.parse(line);
  assert.deepEqual(parsed, { evalTiming: 1, stage: 'case', index: 3, of: 36, ms: 413, elapsedMs: 5000, seedMs: 4, workerMs: 400, workerLoadMs: 301 });
  assert.doesNotMatch(line, /billing|Rex|secret/);
  assert.throws(() => formatTiming({ stage: 'patient-Rex' }), /Unknown eval timing stage/);
  // Non-numeric values never reach the line.
  assert.deepEqual(JSON.parse(formatTiming({ stage: 'done', ms: 'Rex', elapsedMs: 7 })), { evalTiming: 1, stage: 'done', elapsedMs: 7 });
  for (const stage of ['modules-loaded', 'cases-loaded', 'case', 'scored', 'report-written', 'done']) assert.ok(TIMING_STAGES.includes(stage));
});

test('265 unit: the parser reads back only timing lines and labels the last stage', () => {
  const text = [
    'Warning: some other stderr text',
    formatTiming({ stage: 'modules-loaded', elapsedMs: 600 }).trim(),
    '{"evalTiming":1,"stage":"not-a-stage","elapsedMs":1}',
    '{"evalTiming":1,"stage":"case","index":"x"}',
    '{not json',
    formatTiming({ stage: 'cases-loaded', of: 36, elapsedMs: 650 }).trim(),
    formatTiming({ stage: 'case', index: 17, of: 36, ms: 380, elapsedMs: 7000 }).trim(),
  ].join('\n');
  const entries = parseTimings(text);
  assert.deepEqual(entries.map(e => e.stage), ['modules-loaded', 'cases-loaded', 'case']);
  assert.equal(describeStage(entries), 'case 17/36');
  assert.equal(describeStage(entries.slice(0, 1)), 'modules-loaded');
  assert.equal(describeStage([]), 'process start or module load (no stage reported)');
});

test('265 unit: timings are silent unless VET_EVAL_TIMINGS=1', () => {
  const lines = [];
  let clock = 0;
  const off = createTimings({ env: {}, write: line => lines.push(line), now: () => clock });
  off.mark('done');
  assert.equal(off.enabled, false);
  assert.deepEqual(lines, []);
  const on = createTimings({ env: { VET_EVAL_TIMINGS: '1' }, write: line => lines.push(line), now: () => clock });
  clock = 1234.4;
  on.mark('report-written', { ms: 10 });
  assert.equal(on.enabled, true);
  assert.deepEqual(lines.map(l => JSON.parse(l)), [{ evalTiming: 1, stage: 'report-written', ms: 10, elapsedMs: 1234 }]);
  assert.equal(createTimings({ env: { VET_EVAL_TIMINGS: 'yes' }, write: () => assert.fail('must stay silent') }).enabled, false);
});

test('265 unit: the child deadline sits below the test timeout minus the clean-up margin', () => {
  assert.equal(replayBudget({ testTimeoutMs: 180000, cleanupMarginMs: 10000 }), 170000);
  assert.ok(replayBudget({ testTimeoutMs: 180000, cleanupMarginMs: 10000 }) + 10000 <= 180000);
  // The test-only override can shrink the deadline, never extend it.
  assert.equal(replayBudget({ testTimeoutMs: 180000, cleanupMarginMs: 10000, overrideMs: '1500' }), 1500);
  assert.equal(replayBudget({ testTimeoutMs: 180000, cleanupMarginMs: 10000, overrideMs: '999999' }), 170000);
  assert.equal(replayBudget({ testTimeoutMs: 180000, cleanupMarginMs: 10000, overrideMs: '' }), 170000);
  for (const overrideMs of ['0', '-5', 'abc', '1.5']) assert.throws(() => replayBudget({ testTimeoutMs: 180000, cleanupMarginMs: 10000, overrideMs }), /VET_EVAL_REPLAY_BUDGET_MS/);
  assert.throws(() => replayBudget({ testTimeoutMs: 10000, cleanupMarginMs: 10000 }), /clean-up margin/);
});

// A fake CLI: reports two stages, starts a grandchild (like the per-case eval worker), writes into its TMPDIR, then hangs.
const HANGING_CHILD = `
const { spawn } = require('node:child_process');
const fs = require('node:fs'); const path = require('node:path');
process.stderr.write(JSON.stringify({ evalTiming: 1, stage: 'modules-loaded', elapsedMs: 5 }) + '\\n');
process.stderr.write(JSON.stringify({ evalTiming: 1, stage: 'case', index: 2, of: 36, ms: 3, elapsedMs: 9 }) + '\\n');
const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
fs.mkdirSync(path.join(process.env.TMPDIR, 'vetscribe-eval-fake'), { recursive: true });
fs.writeFileSync(process.env.FAKE_PID_FILE, String(grandchild.pid));
fs.writeFileSync(process.env.FAKE_REPORT, '{}');
setInterval(() => {}, 1000);
`;

async function sandbox(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vet-265-runner-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tmpDir = path.join(root, 'tmp-second');
  await mkdir(tmpDir);
  return { root, tmpDir, reportFile: path.join(root, '1.json'), pidFile: path.join(root, 'grandchild.pid') };
}

test('265 integration: a child past its deadline is killed with its process group, named, and its files removed', async t => {
  const { tmpDir, reportFile, pidFile } = await sandbox(t);
  const started = Date.now();
  const error = await runReplay({ label: 'second', args: ['-e', HANGING_CHILD], deadlineMs: 1500, reportFile, tmpDir,
    env: { ...process.env, FAKE_PID_FILE: pidFile, FAKE_REPORT: reportFile } }).then(() => assert.fail('must time out'), e => e);
  assert.ok(error instanceof ReplayError);
  assert.equal(error.kind, 'timeout');
  assert.equal(error.label, 'second');
  assert.equal(error.stage, 'case 2/36');
  assert.ok(error.elapsedMs >= 1500 && Date.now() - started < 10000);
  assert.match(error.message, /replay "second" exceeded its 1500 ms deadline after \d+ ms; last stage: case 2\/36/);
  const grandchild = Number(await readFile(pidFile, 'utf8'));
  for (let i = 0; i < 50 && alive(grandchild); i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(alive(grandchild), false, 'the grandchild in the same process group was killed');
  assert.equal(await exists(reportFile), false);
  assert.equal(await exists(tmpDir), false);
});

test('265 integration: an aborted test kills the replay the same way', async t => {
  const { tmpDir, reportFile, pidFile } = await sandbox(t);
  const controller = new AbortController();
  const running = runReplay({ label: 'first', args: ['-e', HANGING_CHILD], deadlineMs: 60000, reportFile, tmpDir, signal: controller.signal,
    env: { ...process.env, FAKE_PID_FILE: pidFile, FAKE_REPORT: reportFile } });
  while (!await exists(pidFile)) await new Promise(r => setTimeout(r, 20));
  controller.abort();
  const error = await running.then(() => assert.fail('must reject'), e => e);
  assert.equal(error.kind, 'aborted');
  assert.match(error.message, /replay "first" was cancelled after \d+ ms; last stage: case 2\/36/);
  const grandchild = Number(await readFile(pidFile, 'utf8'));
  for (let i = 0; i < 50 && alive(grandchild); i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(alive(grandchild), false);
  assert.equal(await exists(tmpDir), false);
});

test('265 integration: a child that exits non-zero is reported as itself, not as a timeout', async t => {
  const { tmpDir, reportFile } = await sandbox(t);
  await writeFile(reportFile, '{}');
  const child = `process.stderr.write(JSON.stringify({ evalTiming: 1, stage: 'scored', elapsedMs: 4 }) + '\\n'); console.log('FAIL: capture 0%'); process.exit(1);`;
  const error = await runReplay({ label: 'first', args: ['-e', child], deadlineMs: 20000, reportFile, tmpDir, env: process.env })
    .then(() => assert.fail('must reject'), e => e);
  assert.equal(error.kind, 'exit');
  assert.equal(error.code, 1);
  assert.equal(error.stage, 'scored');
  assert.match(error.message, /replay "first" exited with code 1 after \d+ ms; last stage: scored/);
  assert.match(error.message, /FAIL: capture 0%/);
  assert.doesNotMatch(error.message, /deadline/);
  assert.equal(await exists(reportFile), false);
  assert.equal(await exists(tmpDir), false);
  // Killed by a signal from outside is also not a timeout.
  await mkdir(tmpDir);
  const signalled = await runReplay({ label: 'second', args: ['-e', 'process.kill(process.pid, "SIGKILL")'], deadlineMs: 20000, reportFile, tmpDir, env: process.env })
    .then(() => assert.fail('must reject'), e => e);
  assert.equal(signalled.kind, 'exit');
  assert.equal(signalled.signal, 'SIGKILL');
  assert.match(signalled.message, /replay "second" was killed by SIGKILL/);
});

test('265 integration: a passing child resolves with its stdout and stage timings and keeps its report', async t => {
  const { tmpDir, reportFile } = await sandbox(t);
  const child = `require('node:fs').writeFileSync(process.env.FAKE_REPORT, '{"ok":true}'); process.stderr.write(JSON.stringify({ evalTiming: 1, stage: 'done', elapsedMs: 3 }) + '\\n'); console.log('PASS');`;
  const result = await runReplay({ label: 'first', args: ['-e', child], deadlineMs: 20000, reportFile, tmpDir, env: { ...process.env, FAKE_REPORT: reportFile } });
  assert.match(result.stdout, /PASS/);
  assert.deepEqual(result.timings.map(e => e.stage), ['done']);
  assert.deepEqual(JSON.parse(await readFile(reportFile, 'utf8')), { ok: true });
});

test('265 integration: the real replay CLI reports content-free stage timings only when asked', { timeout: 120000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vet-265-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const casesDir = path.join(directory, 'cases');
  await mkdir(casesDir);
  const { loadSuite } = await import('../lib/eval/runner.js');
  const suite = (await loadSuite()).slice(0, 2);
  for (const golden of suite) await writeFile(path.join(casesDir, `${golden.id}.json`), JSON.stringify(golden));
  const run = env => promisify(execFile)(process.execPath, ['scripts/eval.js', '--replay', '--cases', casesDir, '--report', path.join(directory, 'r.json')],
    { timeout: 100000, env: { ...process.env, VET_EVAL_API_KEY: '', EVAL_MAX_CASES: '', ...env } });
  const { stderr } = await run({ VET_EVAL_TIMINGS: '1' });
  const timed = JSON.parse(await readFile(path.join(directory, 'r.json'), 'utf8'));
  const entries = parseTimings(stderr);
  // Round 25 V3: the background bundle build settles whenever it does (or not at all when the run ends first), so its
  // `bundle` line has no fixed place; it carries only a closed outcome and numbers.
  const bundleLines = entries.filter(e => e.stage === 'bundle');
  assert.ok(bundleLines.length <= 1 && bundleLines.every(e => ['ready', 'failed', 'timeout', 'memory', 'stale'].includes(e.outcome)));
  assert.deepEqual(entries.filter(e => e.stage !== 'bundle').map(e => e.stage), ['modules-loaded', 'cases-loaded', 'case', 'case', 'scored', 'report-written', 'done']);
  assert.deepEqual(entries.filter(e => e.stage === 'case').map(e => [e.index, e.of]), [[1, 2], [2, 2]]);
  for (const entry of entries.filter(e => e.stage === 'case')) {
    for (const key of ['ms', 'seedMs', 'workerMs', 'workerLoadMs']) assert.equal(typeof entry[key], 'number', key);
    assert.ok(entry.workerLoadMs <= entry.workerMs);
  }
  for (const golden of suite) assert.ok(!stderr.includes(golden.id), 'no case id in the timings');
  const { stderr: quiet } = await run({ VET_EVAL_TIMINGS: '' });
  assert.deepEqual(parseTimings(quiet), []);
  const untimed = JSON.parse(await readFile(path.join(directory, 'r.json'), 'utf8'));
  assert.deepEqual(untimed.cases, timed.cases, 'timings never change the scored report');
  assert.deepEqual(untimed.totals, timed.totals);
});
