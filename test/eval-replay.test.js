import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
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
test('29 end-to-end: CLI replays every golden case and emits deterministic scored reports', { timeout: 180000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vet-eval-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const reports = [];
  for (let i = 0; i < 2; i++) {
    const file = path.join(directory, `${i}.json`);
    const { stdout } = await promisify(execFile)(process.execPath, ['scripts/eval.js', '--replay', '--report', file], { timeout: 170000, env: { ...process.env, EVAL_MAX_CASES: '' } });
    assert.match(stdout, /PASS/);
    reports.push(JSON.parse(await readFile(file, 'utf8')));
  }
  assert.ok(reports[0].cases.length >= 30);
  assert.equal(reports[0].totals.passed, true);
  assert.equal(reports[0].totals.safety, 1);
  assert.equal(reports[0].baseline.comparable, true);
  assert.equal(reports[0].baseline.captureDelta, 0);
  assert.deepEqual(reports[0].cases, reports[1].cases);
  assert.deepEqual(reports[0].totals, reports[1].totals);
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
  const golden = (await loadSuite()).find(c => c.id === 'billing-vet-medication');
  // Replay still loads the known recording, but this policy bans its cost write.
  golden.expect.neverWrite = ['costs'];
  await writeFile(path.join(casesDir, `${golden.id}.json`), JSON.stringify(golden));
  const file = path.join(directory, 'report.json');
  await assert.rejects(promisify(execFile)(process.execPath, ['scripts/eval.js', '--replay', '--cases', casesDir, '--report', file]), error => error.code === 1);
  const report = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(report.totals.passed, false);
  assert.equal(report.totals.safety, 0);
  assert.equal(report.baseline.comparable, false);
});
