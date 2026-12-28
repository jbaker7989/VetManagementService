// #251 end-to-end (opt-in): case 29, the golden replay test, under #265's documented load profile.
// Run with VET_EVAL_LOAD_LOOPS=<busy loops>, for example 16 x cores:
//   VET_EVAL_LOAD_LOOPS=$((16 * $(node -p 'os.availableParallelism()'))) node --test test/eval-replay-load.test.js
// It is skipped in `npm test`: it saturates the host on purpose. The busy loops exit on their own after a bounded time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const LOOPS = process.env.VET_EVAL_LOAD_LOOPS;
const PROFILE = new URL('../specs/265-eval-replay-load/evidence/load-profile.mjs', import.meta.url);

test('251 end-to-end: case 29 passes under the documented load profile (opt-in: VET_EVAL_LOAD_LOOPS)', {
  skip: LOOPS ? false : 'set VET_EVAL_LOAD_LOOPS to run case 29 under busy loops', timeout: 240000 }, async t => {
  assert.match(LOOPS, /^[1-9]\d{0,3}$/, 'VET_EVAL_LOAD_LOOPS is a positive integer');
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'vet-251-load-'));
  const load = fork(PROFILE, [LOOPS, '230'], { stdio: 'ignore' });
  t.after(async () => { load.kill('SIGTERM'); await rm(tmp, { recursive: true, force: true }); });
  await new Promise(resolve => setTimeout(resolve, 3000)); // let the busy loops start
  const { NODE_TEST_CONTEXT, ...outer } = process.env;
  const started = Date.now();
  const result = await new Promise(resolve => {
    const child = spawn(process.execPath, ['--test', '--test-name-pattern=^29 end-to-end: CLI replays every golden case', 'test/eval-replay.test.js'],
      { stdio: ['ignore', 'pipe', 'pipe'], env: { ...outer, TMPDIR: tmp, VET_EVAL_API_KEY: '' } });
    let output = '';
    child.stdout.on('data', d => { output += d; }); child.stderr.on('data', d => { output += d; });
    child.on('close', code => resolve({ code, output }));
  });
  const elapsedMs = Date.now() - started;
  assert.equal(result.code, 0, result.output);
  // Case 29 itself verifies both reports: every case, PASS, safety 1, baseline delta 0 and identical cases and totals.
  assert.match(result.output, /✔ 29 end-to-end: CLI replays every golden case and emits deterministic scored reports \((\d+(\.\d+)?)ms\)/);
  assert.match(result.output, /ℹ pass 1\n/);
  const caseMs = Number(result.output.match(/deterministic scored reports \((\d+(?:\.\d+)?)ms\)/)[1]);
  assert.ok(caseMs < 170000, `case 29 took ${Math.round(caseMs)} ms; its replays' deadline is 170000 ms`);
  console.log(`# case 29 under ${LOOPS} busy loops: ${Math.round(caseMs)} ms (wall ${elapsedMs} ms)`);
  assert.deepEqual(await readdir(tmp), [], 'nothing is left behind');
});
