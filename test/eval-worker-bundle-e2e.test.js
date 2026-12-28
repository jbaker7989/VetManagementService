// #297 end-to-end: the replay CLI's case workers start at least twice as fast from the per-run bundle as from source,
// with an identical scored report and an unchanged clinicalBehaviorDigest(). Both runs share the host at the same time.
// Round 25 V3: the bundled run is mixed (source workers until the background build is ready); its median is over its
// bundled workers, and its report must match the source run's.
// It imports no #297 module, so before the fix it measures the bug itself: VET_EVAL_BUNDLE has no effect.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from '../lib/eval/runner.js';
import { parseTimings } from '../lib/eval/timings.js';
import { clinicalBehaviorDigest } from '../lib/eval/clinicalReport.js';

const median = values => [...values].sort((a, b) => a - b)[values.length >> 1];
// Everything a replay report scores and traces, without its date and the tool durations (wall-clock numbers).
const scoredReportHash = report => {
  const { date, ...rest } = structuredClone(report);
  for (const trace of rest.diagnostics.cases) for (const tool of trace.tools ?? []) delete tool.durationMs;
  return createHash('sha256').update(JSON.stringify(rest)).digest('hex');
};

async function cliReplay(directory, bundle) {
  const report = path.join(directory, `report-${bundle}.json`);
  const childTmp = path.join(directory, `tmp-${bundle}`);
  await mkdir(childTmp);
  const { VET_EVAL_BUNDLE: _bundle, VET_EVAL_PREWARM: _prewarm, NODE_COMPILE_CACHE: _cache, ...env } = process.env;
  const run = await new Promise(resolve => {
    const child = spawn(process.execPath, ['scripts/eval.js', '--replay', '--report', report], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...env, TMPDIR: childTmp, VET_EVAL_TIMINGS: '1', VET_EVAL_API_KEY: '', EVAL_MAX_CASES: '', VET_EVAL_BUNDLE: bundle } });
    let stdout = '', stderr = '';
    child.stdout.on('data', d => { stdout += d; }); child.stderr.on('data', d => { stderr += d; });
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
  const timings = parseTimings(run.stderr);
  const cases = timings.filter(e => e.stage === 'case');
  // Round 25 V3: the build runs in the background, so a bundled run is mixed: its first forks start from source.
  const own = bundle === '1' ? cases.filter(c => c.bundled === 1) : cases;
  return { ...run, cases, childTmp, outcomes: timings.filter(e => e.stage === 'bundle').map(e => e.outcome),
    report: run.code === 0 ? JSON.parse(await readFile(report, 'utf8')) : null, boot: median(own.map(c => c.workerBootMs)) };
}

test('297 end-to-end: bundled replay workers boot in at most half the time of source workers, with an identical scored report and behaviour digest', { timeout: 170000 }, async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'vet-297-cli-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const digest = await clinicalBehaviorDigest();
  const [bundled, source] = await Promise.all([cliReplay(tmp, '1'), cliReplay(tmp, '0')]);
  for (const run of [bundled, source]) {
    assert.equal(run.code, 0, run.stdout);
    assert.match(run.stdout, /PASS: capture 100\.00%, safety 100\.00%; 36 cases/);
    assert.equal(run.cases.length, 36, 'every fixture still runs');
    assert.ok(run.cases.every(c => typeof c.workerBootMs === 'number'), 'every case reports workerBootMs');
    assert.deepEqual(await readdir(run.childTmp), [], 'no case directory, spare, compile cache or bundle is left behind');
  }
  console.log(`# median workerBootMs: bundled ${bundled.boot} ms (${bundled.cases.filter(c => c.bundled === 1).length} of 36 cases bundled), source ${source.boot} ms`);
  assert.deepEqual(bundled.outcomes, ['ready'], 'the bundle line carries one closed outcome');
  assert.deepEqual(source.outcomes, [], 'VET_EVAL_BUNDLE=0 builds nothing');
  assert.ok(source.cases.every(c => c.bundled === 0));
  assert.ok(bundled.cases.some(c => c.bundled === 0) && bundled.cases.some(c => c.bundled === 1), 'the bundled run is mixed: source workers until the bundle was ready');
  // The scored-report hash check runs before the timing ratio (round 25 V7).
  assert.equal(scoredReportHash(bundled.report), scoredReportHash(source.report), 'a mixed run changes nothing a report scores or traces');
  assert.ok(bundled.boot * 2 <= source.boot, `bundled median workerBootMs ${bundled.boot} must be at most half the source median ${source.boot}`);
  assert.equal(bundled.report.totals.passed, true);
  assert.equal(await clinicalBehaviorDigest(), digest, 'no behaviour-digest input changed');
});
