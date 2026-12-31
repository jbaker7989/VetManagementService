// #251: pre-warmed, single-use eval case workers. Each case still gets a brand-new worker process and temp directory
// (docs/devops/eval-suite.md: "Each case runs in its own worker process"); only the process start and module load move
// off the case's critical path. All cases are the synthetic golden fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { access, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { prewarmDepth, sparesToStart, createCaseLauncher, spawnWorker, PREWARM_FLAG } from '../lib/eval/workerPool.js';
import { loadSuite, runCase, createEvalLauncher, ROOT } from '../lib/eval/runner.js';
import { formatTiming, parseTimings } from '../lib/eval/timings.js';
import { releaseSpareWarmup } from './helpers/eval-worker-fork-trace.mjs';
import { replayBudget, runReplay, runReplays } from './helpers/evalReplay.js';

const exists = file => access(file).then(() => true, () => false);
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitDead = async pid => { for (let i = 0; i < 200 && alive(pid); i++) await new Promise(r => setTimeout(r, 25)); return !alive(pid); };
const suite = await loadSuite();
const byId = id => structuredClone(suite.find(c => c.id === id));
const forkTrace = new URL('./helpers/eval-worker-fork-trace.mjs', import.meta.url).href;
const replayTimeoutMs = 170000;

test('251 unit: prewarm depth defaults to the host rule (4 on a 10-CPU, 16 GiB host; #298), accepts 0 to 8 and refuses anything else', () => {
  assert.equal(PREWARM_FLAG, 'VET_EVAL_PREWARM');
  const resources = () => ({ cpus: 10, memory: 16 * 1024 ** 3 });
  assert.equal(prewarmDepth({ env: {}, resources }), 4);
  assert.equal(prewarmDepth({ env: { VET_EVAL_PREWARM: '' }, resources }), 4);
  assert.equal(prewarmDepth({ env: { VET_EVAL_PREWARM: '0' } }), 0);
  assert.equal(prewarmDepth({ env: { VET_EVAL_PREWARM: '8' } }), 8);
  for (const value of ['9', '-1', '1.5', 'abc', ' 2', '0x2']) assert.throws(() => prewarmDepth({ env: { VET_EVAL_PREWARM: value } }), /VET_EVAL_PREWARM/);
});

test('251 unit: spares are topped up to the depth but never beyond the cases left', () => {
  assert.equal(sparesToStart({ depth: 4, remaining: 35, spares: 0 }), 4);
  assert.equal(sparesToStart({ depth: 4, remaining: 35, spares: 3 }), 1);
  assert.equal(sparesToStart({ depth: 4, remaining: 2, spares: 0 }), 2);
  assert.equal(sparesToStart({ depth: 4, remaining: 2, spares: 3 }), 0);
  assert.equal(sparesToStart({ depth: 4, remaining: 0, spares: 0 }), 0);
  assert.equal(sparesToStart({ depth: 0, remaining: 35, spares: 0 }), 0);
});

function fakeSpawner({ failAt = new Set() } = {}) {
  const slots = [];
  const spawnSlot = async () => {
    const id = slots.length;
    if (failAt.has(id)) { slots.push(null); throw new Error('spawn failed'); }
    const slot = { id, exited: false, disposed: false, ready: Promise.resolve(), async dispose() { slot.disposed = true; } };
    slots.push(slot);
    return slot;
  };
  return { slots, spawnSlot };
}

test('251 unit: the launcher hands out slots in order, replaces a spare that died before its case, and close removes the rest', async () => {
  const { slots, spawnSlot } = fakeSpawner();
  const launcher = createCaseLauncher({ depth: 2, total: 4, spawn: spawnSlot });
  const first = await launcher.take();
  assert.equal(first.id, 0, 'the first case forks on demand');
  assert.equal(slots.length, 3, 'two spares start while the first case runs');
  slots[1].exited = true; // died while loading, before any case was sent to it
  const second = await launcher.take();
  assert.equal(second.id, 3, 'a dead spare is replaced by a fresh fork, never given the case');
  assert.equal(slots[1].disposed, true, 'the dead spare is cleaned up');
  assert.equal(slots.length, 5, 'topped up to the cases left (2), one spare already waiting');
  assert.equal((await launcher.take()).id, 2);
  assert.equal((await launcher.take()).id, 4);
  assert.equal(slots.length, 5, 'no spare is started beyond the last case');
  await launcher.close();

  // Close disposes every spare that never got a case, and the launcher refuses more work.
  const more = fakeSpawner();
  const busy = createCaseLauncher({ depth: 3, total: 10, spawn: more.spawnSlot });
  await busy.take();
  await busy.close();
  assert.deepEqual(more.slots.map(s => s.disposed), [false, true, true, true], 'the taken slot belongs to its case; the spares are removed');
  await assert.rejects(busy.take(), /closed/);

  // A spare whose fork failed is replaced once; a failing replacement is reported, not swallowed.
  const flaky = fakeSpawner({ failAt: new Set([1]) });
  const retried = createCaseLauncher({ depth: 1, total: 3, spawn: flaky.spawnSlot });
  await retried.take();
  assert.equal((await retried.take()).id, 2);
  await retried.close();
  const broken = fakeSpawner({ failAt: new Set([0]) });
  await assert.rejects(createCaseLauncher({ depth: 0, total: 1, spawn: broken.spawnSlot }).take(), /spawn failed/);
});

test('251 unit: timing lines carry workerBootMs', () => {
  const line = formatTiming({ stage: 'case', index: 1, of: 36, ms: 40, workerMs: 30, workerLoadMs: 0, workerBootMs: 312.6 });
  assert.deepEqual(JSON.parse(line), { evalTiming: 1, stage: 'case', index: 1, of: 36, ms: 40, workerMs: 30, workerLoadMs: 0, workerBootMs: 313 });
  assert.deepEqual(parseTimings(line).map(e => e.workerBootMs), [313]);
});

test('251 integration: pre-warmed cases each get a fresh worker and directory, and no state crosses cases', async () => {
  const workers = [];
  const spawned = [];
  const timing = [];
  const launcher = createEvalLauncher({ depth: 2, total: 3, onSpawn: worker => spawned.push(worker.pid) });
  try {
    const options = { replay: true, launcher, onWorker: worker => workers.push(worker), onTiming: t => timing.push(t) };
    const a = await runCase(byId('intake-new-rabbit'), options);
    assert.equal(spawned.length, 3, 'the first case starts both spares');
    const spares = spawned.filter(pid => pid !== workers[0].pid);
    const b = await runCase(byId('billing-vet-medication'), options);
    const c = await runCase(byId('intake-new-rabbit'), options);
    assert.deepEqual(workers.slice(1).map(w => w.pid), spares, 'later cases use the spares forked during the first case');
    assert.equal(new Set(workers.map(w => w.pid)).size, 3, 'one process per case');
    assert.equal(new Set(workers.map(w => w.directory)).size, 3, 'one directory per case');
    for (const worker of workers) {
      assert.equal(await exists(worker.directory), false, 'the case directory is removed');
      assert.ok(await waitDead(worker.pid), 'the case worker has exited');
    }
    // The same case gives the same result after another case ran: nothing it wrote or loaded carried over.
    const isolated = await runCase(byId('billing-vet-medication'), { replay: true });
    const strip = ({ diagnostics, ...score }) => ({ ...score, tools: diagnostics.tools.map(t => [t.name, t.outcome]) });
    assert.deepEqual(strip(b), strip(isolated));
    assert.deepEqual(strip(a), strip(c));
    assert.ok(timing.every(t => typeof t.workerBootMs === 'number' && typeof t.workerLoadMs === 'number'));
  } finally { await launcher.close(); }
});

test('251 integration: a worker killed mid-case is reported as worker_failed and its directory removed', async () => {
  const launcher = createEvalLauncher({ depth: 1, total: 2 });
  try {
    let worker;
    const failure = await runCase(byId('billing-vet-medication'), { replay: true, launcher,
      onWorker: w => { worker = w; process.kill(w.pid, 'SIGKILL'); } }).then(() => null, error => error);
    assert.ok(failure, 'the case fails; it is never silently dropped or retried on another worker');
    assert.equal(failure.diagnostics.outcome, 'execution_failed');
    assert.equal(failure.diagnostics.errorCode, 'worker_failed');
    assert.equal(await exists(worker.directory), false);
    assert.ok(await waitDead(worker.pid));
    // The next case still runs on its own pre-warmed worker.
    const next = await runCase(byId('intake-new-rabbit'), { replay: true, launcher });
    assert.equal(next.safetyPassed, true);
  } finally { await launcher.close(); }
});

test('251 integration: closing the launcher kills spare workers and removes their directories and the compile cache, never writing to the repository', async t => {
  const spawned = [];
  const launcher = createEvalLauncher({ depth: 3, total: 10, compileCache: true, onSpawn: s => spawned.push(s) });
  t.after(() => launcher.close());
  const result = await runCase(byId('intake-new-rabbit'), { replay: true, launcher });
  assert.equal(result.safetyPassed, true);
  assert.equal(spawned.length, 4, 'the case worker and three spares');
  const [{ compileCache }] = spawned;
  assert.ok(compileCache, 'the run has a compile cache');
  assert.ok(spawned.every(s => s.compileCache === compileCache), 'one cache per run');
  assert.ok(compileCache.startsWith(path.join(os.tmpdir(), 'vetscribe-eval-cache-')), 'the cache lives in the system temp directory');
  assert.ok(!path.resolve(compileCache).startsWith(path.resolve(ROOT)), 'never inside the repository');
  assert.ok(await exists(compileCache), 'the finished case wrote the cache');
  await launcher.close();
  for (const s of spawned) {
    assert.ok(await waitDead(s.pid), 'no spare outlives the launcher');
    assert.equal(await exists(s.directory), false, 'no spare directory outlives the launcher');
  }
  assert.equal(await exists(compileCache), false, 'the compile cache is removed with the run');
});

function cliReplaySpec(directory, { cpus, depth, limit = '' }) {
  const label = `${cpus}-CPU depth ${depth}`;
  const reportFile = path.join(directory, `report-${depth}.json`);
  const tmpDir = path.join(directory, `tmp-${depth}`);
  const { NODE_COMPILE_CACHE: _cache, ...env } = process.env;
  return { label, reportFile, tmpDir,
    deadlineMs: replayBudget({ testTimeoutMs: replayTimeoutMs, cleanupMarginMs: 10000 }),
    args: ['--import', forkTrace, path.join(ROOT, 'scripts/eval.js'), '--replay', '--report', reportFile],
    env: { ...env, TMPDIR: tmpDir, TEMP: tmpDir, TMP: tmpDir, VET_EVAL_API_KEY: '', EVAL_MAX_CASES: limit, [PREWARM_FLAG]: String(depth),
      VET_EVAL_BUNDLE: '1', VET_329_CPUS: String(cpus), VET_329_CONTROL_WARMUP: depth === 1 ? '1' : '' } };
}

async function readReplay(run, { reportFile, tmpDir }) {
  const forkedAfter = Array.from(run.stderr.matchAll(/^eval-worker-forked-after (\d+)$/gm), match => Number(match[1]));
  return { ...run, forkedAfter, tmpDir, depth: run.timings.find(e => e.stage === 'cases-loaded')?.prewarm,
    cases: run.timings.filter(e => e.stage === 'case'), report: JSON.parse(await readFile(reportFile, 'utf8')) };
}

function assertControlledWarmup(run, cpus) {
  assert.match(run.stderr, new RegExp(`^eval-worker-host-cpus ${cpus}$`, 'm'), 'the CLI must see the emulated host');
  assert.match(run.stderr, /^eval-worker-spare-ready-before-first-dispatch$/m, 'the real spare must report ready before the first case is dispatched');
  assert.match(run.stderr, /^eval-worker-controlled-spare-used-for 2$/m, 'the worker that warmed up must be used for case two');
  assert.deepEqual(run.forkedAfter.slice(0, 2), [0, 0], 'the controlled spare was forked before the first case finished');
  assert.ok(run.cases[1].workerBootMs > 0, 'case two reports the real worker boot duration');
  assert.equal(run.cases[1].workerLoadMs, 0, 'case two spends zero time waiting for a ready spare');
}

async function assertReplayCleanup(run) {
  const artifacts = Array.from(run.stderr.matchAll(/^eval-worker-artifacts (.+)$/gm), match => JSON.parse(match[1]));
  assert.equal(artifacts.length, run.cases.length, 'observe the case and cache directories at every fork');
  for (const [directory, cache] of artifacts) {
    assert.equal(path.dirname(directory), run.tmpDir, 'the case directory is created in the replay temp directory');
    assert.ok(cache, 'the worker gets a per-run compile cache');
    assert.equal(path.dirname(cache), run.tmpDir, 'the compile cache is created in the replay temp directory');
  }
  assert.deepEqual(await readdir(run.tmpDir), [], 'no case directory, spare or compile cache is left behind');
}

test('329 end-to-end: a replay on one emulated CPU hides controlled spare startup at depth one', { timeout: replayTimeoutMs }, async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'vet-329-cli-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const spec = cliReplaySpec(tmp, { cpus: 1, depth: 1, limit: '4' });
  const warm = await readReplay(await runReplay({ ...spec, signal: t.signal }), spec);
  assert.match(warm.stdout, /PASS: capture 100\.00%, safety 100\.00%; 4 cases/);
  assert.equal(warm.depth, 1);
  assert.equal(warm.cases.length, 4);
  assertControlledWarmup(warm, 1);
  await assertReplayCleanup(warm);
});

test('329 unit: releasing a spare waits for ready IPC and removes the listeners', async () => {
  const spare = new EventEmitter();
  const sent = [];
  spare.send = message => sent.push(message);
  const ready = releaseSpareWarmup(spare);
  assert.deepEqual(sent, [{ evalWarmupRelease: 1 }]);
  spare.emit('message', { unrelated: true });
  let settled = false;
  const outcome = ready.then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, 'unrelated IPC cannot release the first case');
  spare.emit('message', { ready: 1, bootMs: 10 });
  await outcome;
  for (const event of ['message', 'error', 'exit']) assert.equal(spare.listenerCount(event), 0);
});

test('329 integration: a stalled spare has a bounded readiness wait and is disposed', { timeout: 10000 }, async () => {
  const spare = await spawnWorker({ script: path.join(ROOT, 'lib/eval/worker.js'), cwd: ROOT,
    environment: directory => ({ ...process.env, VET_DATA_DIR: directory, VET_329_WARMUP_GATE: 'stall',
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${forkTrace}`].filter(Boolean).join(' ') }) });
  try {
    const [waiting] = await once(spare.child, 'message', { signal: AbortSignal.timeout(5000) });
    assert.deepEqual(waiting, { evalWarmupGated: 1 }, 'the real worker is paused before loading its case modules');
    await assert.rejects(releaseSpareWarmup(spare.child, { signal: AbortSignal.timeout(250) }), /spare worker \d+ did not report ready: the IPC wait reached its deadline/i);
    assert.equal(spare.readyAt, null);
    assert.equal(spare.exited, false, 'the gate times out while the real worker is still waiting');
  } finally { await spare.dispose(); }
  assert.equal(await exists(spare.directory), false);
  assert.ok(await waitDead(spare.pid), 'the stalled worker is reaped');
});

test('251 end-to-end: the replay CLI uses spare workers forked ahead of their cases and produces an unchanged report', { timeout: replayTimeoutMs }, async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'vet-251-cli-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const specs = [1, 0].map(depth => cliReplaySpec(tmp, { cpus: 2, depth }));
  const runs = await runReplays(specs, { signal: t.signal });
  const [warm, cold] = await Promise.all(runs.map((run, index) => readReplay(run, specs[index])));
  for (const run of [warm, cold]) {
    assert.match(run.stdout, /PASS: capture 100\.00%, safety 100\.00%; 36 cases/);
    assert.equal(run.cases.length, 36, 'every fixture still runs');
    assert.equal(run.forkedAfter.length, run.cases.length, 'observe which fork actually ran each case');
    assert.ok(run.cases.every(c => typeof c.workerBootMs === 'number' && typeof c.workerLoadMs === 'number'), 'every case reports both start-up numbers');
    await assertReplayCleanup(run);
  }
  assert.equal(warm.depth, 1);
  assert.equal(cold.depth, 0);
  assertControlledWarmup(warm, 2);
  assert.match(cold.stderr, /^eval-worker-host-cpus 2$/m);
  const caseIndexes = cold.cases.map((_, index) => index);
  assert.deepEqual(cold.forkedAfter, caseIndexes, 'each on-demand fork starts after every preceding case exits');
  assert.deepEqual(warm.forkedAfter, caseIndexes.map(index => Math.max(0, index - 1)), 'each spare starts during the preceding case');
  assert.equal(warm.report.totals.passed, true);
  assert.equal(warm.report.totals.safety, 1);
  assert.deepEqual(warm.report.cases, cold.report.cases, 'pre-warming changes no scored case');
  assert.deepEqual(warm.report.totals, cold.report.totals);
});
