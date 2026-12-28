// Round 22 validation V1 (#251 AC2): an interrupted eval run (Ctrl-C to the process group, or SIGTERM to the CLI) removes
// every case worker it started, every case directory and the run's compile cache. Before, the spares died with the group
// before their own orphan clean-up ran, so each Ctrl-C left the spares' `vetscribe-eval-*` directories and the run's
// `vetscribe-eval-cache-*` directory (about 10 MB) behind. All cases are the synthetic golden fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readdir, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { createCaseLauncher } from '../lib/eval/workerPool.js';
import { createEvalLauncher, ROOT } from '../lib/eval/runner.js';

const exists = file => access(file).then(() => true, () => false);
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const until = async (check, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 25))) if (await check()) return true; return check(); };

test('251 unit (validation V1): abortSync disposes the taken slot and every spare at once, and the launcher refuses more work', async () => {
  const slots = [];
  const spawnSlot = async () => {
    const slot = { id: slots.length, exited: false, sync: 0, async: 0, ready: Promise.resolve(),
      async dispose() { slot.async += 1; }, disposeSync() { slot.sync += 1; } };
    slots.push(slot);
    return slot;
  };
  const launcher = createCaseLauncher({ depth: 3, total: 10, spawn: spawnSlot });
  const taken = await launcher.take();
  await new Promise(resolve => setImmediate(resolve)); // let the spares' spawns settle
  assert.equal(slots.length, 4, 'one taken slot and three spares');
  launcher.abortSync();
  assert.deepEqual(slots.map(s => s.sync), [1, 1, 1, 1], 'the taken slot and every spare are disposed synchronously');
  await taken.dispose(); // the interrupted case's own clean-up afterwards is harmless
  launcher.abortSync();
  assert.deepEqual(slots.map(s => s.sync), [1, 1, 1, 1], 'a slot is disposed once');
  await assert.rejects(launcher.take(), /closed/);
});

test('251 integration (validation V1): abortSync on a real launcher kills its workers and removes their directories and the compile cache', async t => {
  const spawned = [];
  const launcher = createEvalLauncher({ depth: 2, total: 5, compileCache: true, env: { ...process.env, NODE_COMPILE_CACHE: '' },
    onSpawn: worker => spawned.push(worker) });
  t.after(async () => { await launcher.close(); for (const w of spawned) { try { process.kill(w.pid, "SIGKILL"); } catch { /* gone */ } await rm(w.directory, { recursive: true, force: true }); } });
  const taken = await launcher.take();
  assert.ok(await until(() => spawned.length === 3), 'one taken worker and two spares');
  await taken.ready;
  const cache = spawned[0].compileCache;
  assert.ok(cache && path.dirname(cache) === path.resolve(os.tmpdir()), 'the compile cache is in the system temp directory');
  launcher.abortSync();
  for (const worker of spawned) {
    assert.equal(await exists(worker.directory), false, 'the worker directory is removed at once');
    assert.ok(await until(() => !alive(worker.pid)), 'the worker is killed');
  }
  assert.equal(await exists(cache), false, 'the compile cache is removed at once');
  await launcher.close(); // the normal close afterwards is harmless
});

async function interruptedRun(t, { group, signal }) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'vet-r22v1-'));
  const out = await mkdtemp(path.join(os.tmpdir(), 'vet-r22v1-report-'));
  t.after(() => Promise.all([rm(tmp, { recursive: true, force: true }), rm(out, { recursive: true, force: true })]));
  const { NODE_TEST_CONTEXT, NODE_COMPILE_CACHE, ...outer } = process.env;
  const child = spawn(process.execPath, ['scripts/eval.js', '--replay', '--report', path.join(out, 'report.json')], { cwd: ROOT, detached: group,
    stdio: ['ignore', 'ignore', 'pipe'], env: { ...outer, TMPDIR: tmp, VET_EVAL_API_KEY: '', VET_EVAL_TIMINGS: '1', VET_EVAL_PREWARM: '4' } });
  t.after(() => { try { process.kill(group ? -child.pid : child.pid, 'SIGKILL'); } catch { /* gone */ } });
  const closed = new Promise(resolve => child.on('close', (code, sig) => resolve({ code, sig })));
  let stderr = '';
  await new Promise((resolve, reject) => {
    child.stderr.on('data', chunk => { stderr += chunk; if (/"stage":"case"/.test(stderr)) resolve(); });
    closed.then(() => reject(new Error('the eval run ended before its first case')));
  });
  // A case has finished: spares are loading or waiting, the next case is running, and the cache is in use.
  const before = await readdir(tmp);
  assert.ok(before.some(n => n.startsWith('vetscribe-eval-cache-')) && before.filter(n => /^vetscribe-eval-(?!cache-)/.test(n)).length >= 2,
    `a run in progress has case directories and a compile cache (${before.length} entries)`);
  process.kill(group ? -child.pid : child.pid, signal);
  const result = await closed;
  if (group) assert.ok(await until(() => !alive(-child.pid)), 'the whole process group has exited');
  assert.ok(await until(async () => (await readdir(tmp)).length === 0), `nothing is left behind: ${(await readdir(tmp)).join(', ')}`);
  assert.equal(await exists(path.join(out, 'report.json')), false, 'an interrupted run writes no report');
  return result;
}

test('251 end-to-end (validation V1): Ctrl-C (SIGINT to the process group) during a replay leaves no worker, directory or compile cache', async t => {
  const { code } = await interruptedRun(t, { group: true, signal: 'SIGINT' });
  assert.equal(code, 130, 'the CLI exits 130 after cleaning up');
});

test('251 end-to-end (validation V1): SIGTERM to the CLI during a replay leaves no worker, directory or compile cache', async t => {
  const { code } = await interruptedRun(t, { group: false, signal: 'SIGTERM' });
  assert.equal(code, 143, 'the CLI exits 143 after cleaning up');
});
