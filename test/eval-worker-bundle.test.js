// #297: replay case workers fork from one per-run bundle of the worker's sources (lib/eval/workerBundle.js), so each
// worker links one module instead of ~2,300. Every case still gets its own single-use process and directory; a corrupt,
// stale or unbuildable bundle is rebuilt or falls back to the sources. All cases are the synthetic golden fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { access, appendFile, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BUILD_RSS_MB, BUNDLE_FLAG, BUNDLE_OUTCOMES, MAX_BUILDS, WORKER_SOURCE, buildFits, bundleState, bundleWaits, bundleWanted, buildWorkerBundle, createWorkerBundle, unsupportedInputs, withOwnLocation } from '../lib/eval/workerBundle.js';
import { createEvalLauncher, loadSuite, runCase } from '../lib/eval/runner.js';
import { REPLAY_BASE_RSS_MB } from '../lib/eval/workerPool.js';
import { formatTiming, parseTimings } from '../lib/eval/timings.js';

const exists = file => access(file).then(() => true, () => false);
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitDead = async pid => { for (let i = 0; i < 200 && alive(pid); i++) await new Promise(r => setTimeout(r, 25)); return !alive(pid); };
const suite = await loadSuite();
const byId = id => structuredClone(suite.find(c => c.id === id));
const strip = ({ diagnostics, ...score }) => ({ ...score, tools: diagnostics.tools.map(t => [t.name, t.outcome]) });

test('297 unit: the bundle is used for replay runs only, by default, and VET_EVAL_BUNDLE accepts only 0 or 1', () => {
  assert.equal(bundleWanted({ replay: true, env: {} }), true);
  assert.equal(bundleWanted({ replay: true, env: { [BUNDLE_FLAG]: '' } }), true);
  assert.equal(bundleWanted({ replay: true, env: { [BUNDLE_FLAG]: '1' } }), true);
  assert.equal(bundleWanted({ replay: true, env: { [BUNDLE_FLAG]: '0' } }), false);
  // PR #330 CI: `wait` is the test seam that makes a replay wait for its bundle before its first fork (E1).
  assert.equal(bundleWanted({ replay: true, env: { [BUNDLE_FLAG]: 'wait' } }), true);
  assert.equal(bundleWaits({ env: { [BUNDLE_FLAG]: 'wait' } }), true);
  for (const value of [undefined, '', '0', '1']) assert.equal(bundleWaits({ env: { [BUNDLE_FLAG]: value } }), false);
  assert.equal(bundleWanted({ replay: false, env: { [BUNDLE_FLAG]: '1' } }), false, 'never for a live or synthetic run');
  for (const bad of ['2', 'yes', ' 1', 'true']) assert.throws(() => bundleWanted({ replay: true, env: { [BUNDLE_FLAG]: bad } }), /VET_EVAL_BUNDLE must be 0 or 1/);
  assert.throws(() => createEvalLauncher({ depth: 0, synthetic: true, bundle: true }), /replay runs only/);
});

test('297 unit: only an intact bundle whose every input is unchanged is fresh; anything else is corrupt or stale', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vet-297-state-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'worker.mjs');
  const input = path.join(dir, 'input.js');
  await writeFile(script, 'export {};\n');
  await writeFile(input, 'export const a = 1;\n');
  const { createHash } = await import('node:crypto');
  const { statSync } = await import('node:fs');
  const manifest = () => ({ script, sha256: createHash('sha256').update('export {};\n').digest('hex'),
    inputs: { [input]: { size: statSync(input).size, mtimeMs: statSync(input).mtimeMs } } });
  assert.equal(bundleState(null), 'missing');
  const fresh = manifest();
  assert.equal(bundleState(fresh), 'fresh');
  await utimes(input, new Date(), new Date(Date.now() + 5000));
  assert.equal(bundleState(fresh), 'stale', 'an input touched since the build');
  const touched = manifest();
  await writeFile(input, 'export const a = 22;\n');
  assert.equal(bundleState(touched), 'stale', 'an input whose size changed');
  const edited = manifest();
  await rm(input);
  assert.equal(bundleState(edited), 'stale', 'an input that went away');
  await writeFile(input, 'export const a = 22;\n');
  const intact = manifest();
  await appendFile(script, '// tampered\n');
  assert.equal(bundleState(intact), 'corrupt', 'the bundle is not the bytes that were built');
  await rm(script);
  assert.equal(bundleState(intact), 'corrupt', 'the bundle is unreadable');
});

test('297 unit: a run builds once, reuses a fresh bundle, rebuilds a stale or corrupt one, and otherwise starts from the sources', async () => {
  const states = [];
  const built = [];
  const fakeBuild = ({ directory, file }) => { built.push(file); return Promise.resolve({ script: path.join(directory, file) }); };
  const state = () => states.shift() ?? 'fresh';
  const bundler = createWorkerBundle({ build: fakeBuild, state });
  bundler.start();
  await bundler.ready();
  const first = await bundler.script();
  assert.equal(first.bundled, true);
  assert.ok(first.script.startsWith(path.join(os.tmpdir(), 'vetscribe-eval-bundle-')), 'the bundle lives in the system temp directory');
  assert.deepEqual((await Promise.all([bundler.script(), bundler.script()])).map(s => s.script), [first.script, first.script], 'fresh: reused, never rebuilt');
  assert.equal(bundler.builds, 1);
  states.push('stale'); // the next check finds an input changed: this fork starts from source while it is rebuilt
  assert.deepEqual(await bundler.script(), { script: WORKER_SOURCE, bundled: false });
  await bundler.ready();
  const rebuilt = await bundler.script();
  assert.equal(rebuilt.bundled, true);
  assert.notEqual(rebuilt.script, first.script, 'a rebuild writes a new file; a running worker keeps its own');
  states.push('corrupt');
  assert.equal((await bundler.script()).bundled, false);
  await bundler.ready();
  assert.equal((await bundler.script()).script.endsWith('worker-3.mjs'), true);
  states.push('stale');
  assert.deepEqual(await bundler.script(), { script: WORKER_SOURCE, bundled: false }, `after ${MAX_BUILDS} builds a changing run starts from source`);
  await bundler.ready();
  assert.deepEqual(await bundler.script(), { script: WORKER_SOURCE, bundled: false });
  assert.equal(bundler.outcome, 'stale');
  assert.deepEqual(built, ['worker-1.mjs', 'worker-2.mjs', 'worker-3.mjs']);
  const directory = bundler.directory;
  assert.ok(await exists(directory));
  await bundler.release();
  assert.equal(await exists(directory), false, 'released with the run');

  const failing = createWorkerBundle({ build: () => Promise.resolve(null) });
  failing.start();
  await failing.ready();
  assert.deepEqual(await failing.script(), { script: WORKER_SOURCE, bundled: false }, 'no bundle: the sources');
  assert.deepEqual(await failing.script(), { script: WORKER_SOURCE, bundled: false });
  assert.equal(failing.builds, 1, 'a failed build is not retried for every case');
  assert.equal(failing.outcome, 'failed');
  await failing.release();

  const released = createWorkerBundle({ build: fakeBuild });
  released.releaseSync();
  assert.deepEqual(await released.script(), { script: WORKER_SOURCE, bundled: false }, 'nothing is built after an interrupted run');
  assert.equal(released.directory, null);
});

// Round 25 validation V3: a fork never waits for the build. A build held open (or taking minutes under a CPU quota)
// leaves every fork on source; a timed-out build is stopped and the run stays on source; a build that would not fit
// the run's memory share (V4) never starts. Each settled build reports one closed outcome, never a path.
test('round 25 V3 unit: script() never waits for the build; a timed-out or memory-refused build leaves the run on source', { timeout: 30000 }, async () => {
  let finish;
  const settled = [];
  const held = createWorkerBundle({ build: ({ directory, file }) => new Promise(resolve => { finish = () => resolve({ script: path.join(directory, file) }); }),
    state: () => 'fresh', onSettle: s => settled.push(s) });
  held.start();
  const waited = await Promise.race([held.script(), new Promise(resolve => setTimeout(() => resolve('waited'), 200))]);
  assert.deepEqual(waited, { script: WORKER_SOURCE, bundled: false }, 'a fork while the build runs starts from source at once');
  assert.equal(held.builds, 1, 'the fork did not start another build');
  for (let i = 0; i < 2; i++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(finish, 'the build started in the background');
  finish();
  await held.ready();
  assert.equal((await held.script()).bundled, true, 'forks after the bundle is ready use it');
  assert.deepEqual(settled, [], 'the outcome is reported once, when the run ends');
  await held.release();
  held.releaseSync();
  assert.deepEqual(settled.map(s => s.outcome), ['ready'], 'exactly once');
  assert.ok(settled.every(s => Object.keys(s).sort().join() === 'ms,outcome' && typeof s.ms === 'number'), 'a closed outcome and a duration only');

  let aborted = false;
  const slowSettled = [];
  const slow = createWorkerBundle({ timeoutMs: 50, build: ({ signal }) => new Promise(() => { signal.addEventListener('abort', () => { aborted = true; }); }),
    onSettle: s => slowSettled.push(s.outcome) });
  slow.start();
  await slow.ready();
  assert.equal(aborted, true, 'a timed-out build is stopped');
  assert.deepEqual(await slow.script(), { script: WORKER_SOURCE, bundled: false });
  assert.equal(slow.builds, 1, 'and never retried');
  await slow.release();
  assert.deepEqual(slowSettled, ['timeout']);

  const GiB = 1024 ** 3;
  assert.equal(buildFits({ memory: 4 * GiB }), false, 'a 4 GiB host: two replays plus their builds exceed a quarter of memory');
  assert.equal(buildFits({ memory: 8 * GiB }), true);
  assert.equal(buildFits({ memory: 16e9 }), true, "GitHub's ubuntu-latest");
  assert.equal(buildFits({ memory: 0 }), true, 'unknown memory allows the build');
  assert.equal(REPLAY_BASE_RSS_MB + BUILD_RSS_MB, 800);
  // The build runs beside the source workers forked meanwhile: the CLI, the build and (depth + 1) workers must fit.
  assert.equal(buildFits({ memory: 16e9 }, 3), true, "ubuntu-latest's default depth of 3: 1600 MB of a 1907 MB share");
  assert.equal(buildFits({ memory: 16e9 }, 4), true, '1800 MB');
  assert.equal(buildFits({ memory: 16e9 }, 8), false, 'depth 8: 2600 MB');
  assert.equal(buildFits({ memory: 8 * GiB }, 2), false, 'an 8 GiB host at depth 2: 1400 MB of a 1024 MB share');
  assert.equal(buildFits({ memory: 8 * GiB }, 0), true, '1000 MB');
  const deep = createWorkerBundle({ build: () => { called++; return Promise.resolve(null); }, depth: 8, resources: () => ({ cpus: 10, memory: 16e9 }) });
  deep.start();
  assert.equal(deep.outcome, 'memory', 'the run depth counts');
  await deep.release();
  let called = 0;
  const memorySettled = [];
  const small = createWorkerBundle({ build: () => { called++; return Promise.resolve(null); }, resources: () => ({ cpus: 4, memory: 4 * GiB }), onSettle: s => memorySettled.push(s.outcome) });
  small.start();
  assert.deepEqual(await small.script(), { script: WORKER_SOURCE, bundled: false });
  assert.equal(called, 0, 'never built');
  assert.equal(small.outcome, 'memory');
  assert.equal(small.directory, null, 'nothing created');
  await small.release();
  assert.deepEqual(memorySettled, ['memory'], 'a refused build is still recorded, once');
  assert.deepEqual([...BUNDLE_OUTCOMES], ['ready', 'failed', 'timeout', 'memory', 'stale', 'cancelled']);
});

// Round 25 V3, PR #330 CI: on the loaded GitHub runner the replay ended before the niced background build, and
// release() stopped the build without reporting, so the run recorded no bundle outcome at all.
test('round 25 V3 unit: a run that ends before its build records exactly one outcome, cancelled, and so does an interrupted one', { timeout: 30000 }, async () => {
  for (const end of ['release', 'releaseSync']) {
    const settled = [];
    let aborted = false;
    const bundler = createWorkerBundle({ build: ({ signal }) => new Promise(resolve => { signal.addEventListener('abort', () => { aborted = true; resolve(null); }); }),
      onSettle: s => settled.push(s.outcome) });
    bundler.start();
    assert.deepEqual(await bundler.script(), { script: WORKER_SOURCE, bundled: false });
    if (end === 'release') await bundler.release(); else bundler.releaseSync();
    await bundler.release();
    assert.equal(aborted, true, `${end}: the running build is stopped`);
    assert.deepEqual(settled, ['cancelled'], `${end}: exactly one outcome`);
  }
  const states = [];
  const rebuilt = [];
  const changing = createWorkerBundle({ build: ({ directory, file }) => Promise.resolve({ script: path.join(directory, file) }), state: () => states.shift() ?? 'fresh',
    onSettle: s => rebuilt.push(s.outcome) });
  changing.start();
  await changing.ready();
  assert.equal((await changing.script()).bundled, true);
  states.push('stale');
  assert.equal((await changing.script()).bundled, false, 'stale: rebuilt in the background');
  await changing.ready();
  assert.equal((await changing.script()).bundled, true);
  assert.equal(changing.builds, 2);
  await changing.release();
  assert.deepEqual(rebuilt, ['ready'], 'a rebuild does not add a second outcome');
});

test('297 unit: modules keep their own location, and a module-relative lookup the bundle cannot keep refuses it', async () => {
  const file = path.join(os.tmpdir(), 'x', 'mod.js');
  assert.equal(withOwnLocation(file, 'export const a = 1;\n'), 'export const a = 1;\n', 'a module without import.meta is unchanged');
  const located = withOwnLocation(file, '#!/usr/bin/env node\nexport const u = import.meta.url;\n');
  assert.ok(located.startsWith('#!/usr/bin/env node\nvar __vetEvalMetaUrl = '), 'after the hashbang');
  assert.ok(located.includes(JSON.stringify(new URL(`file://${file}`).href)) && located.includes(JSON.stringify(path.dirname(file))));
  assert.deepEqual(unsupportedInputs({ '/b.cjs': 'module.exports = __dirname;', '/a.js': 'export {}', '/c.js': 'require.resolve("x")',
    '/d.js': 'import.meta.resolve("y")', '/e.js': 'const r = createRequire(u)', '/f.js': 'const s = "__dirnames"' }), ['/b.cjs', '/c.js', '/d.js', '/e.js']);
  assert.equal(await buildWorkerBundle({ directory: os.tmpdir(), load: () => Promise.reject(new Error('no esbuild')) }), null, 'no esbuild: no bundle');
});

test('297 integration: bundled pre-warmed cases each get a fresh worker and directory, and no state crosses cases', async () => {
  const workers = [];
  const spawned = [];
  const timing = [];
  const launcher = createEvalLauncher({ depth: 2, total: 3, bundle: true, onSpawn: s => spawned.push(s) });
  let bundleDirectory;
  try {
    await launcher.bundle.ready(); // round 25 V3: forks before the bundle is ready start from source
    const options = { replay: true, launcher, onWorker: worker => workers.push(worker), onTiming: t => timing.push(t) };
    const a = await runCase(byId('intake-new-rabbit'), options);
    const b = await runCase(byId('billing-vet-medication'), options);
    const c = await runCase(byId('intake-new-rabbit'), options);
    assert.equal(spawned.length, 3);
    assert.ok(spawned.every(s => s.bundled === true), 'every replay worker started from the bundle');
    assert.equal(new Set(spawned.map(s => s.script)).size, 1, 'one bundle per run');
    bundleDirectory = path.dirname(spawned[0].script);
    assert.ok(bundleDirectory.startsWith(path.join(os.tmpdir(), 'vetscribe-eval-bundle-')), 'the bundle lives in the system temp directory');
    assert.equal(new Set(workers.map(w => w.pid)).size, 3, 'one process per case');
    assert.equal(new Set(workers.map(w => w.directory)).size, 3, 'one directory per case');
    for (const worker of workers) {
      assert.equal(await exists(worker.directory), false, 'the case directory is removed');
      assert.ok(await waitDead(worker.pid), 'the case worker has exited');
    }
    // The same case gives the same result after another case ran, and the same result as a worker started from source.
    const isolated = await runCase(byId('billing-vet-medication'), { replay: true });
    assert.deepEqual(strip(b), strip(isolated));
    assert.deepEqual(strip(a), strip(c));
    assert.ok(timing.every(t => typeof t.workerBootMs === 'number'));
  } finally { await launcher.close(); }
  assert.equal(await exists(bundleDirectory), false, 'the bundle is removed with the run');
});

test('297 integration: a corrupt bundle is rebuilt before the next fork, a run without esbuild starts from source, and an interrupted run leaves no bundle', async () => {
  const spawned = [];
  const launcher = createEvalLauncher({ depth: 0, total: 3, bundle: true, onSpawn: s => spawned.push(s) });
  try {
    await launcher.bundle.ready();
    assert.equal((await runCase(byId('intake-new-rabbit'), { replay: true, launcher })).safetyPassed, true);
    // Only ever corrupt the run's own bundle in the system temp directory, never a source file.
    assert.equal(spawned[0].bundled, true, 'the first worker started from the bundle');
    assert.ok(spawned[0].script !== WORKER_SOURCE && path.resolve(spawned[0].script).startsWith(path.resolve(os.tmpdir()) + path.sep), 'the bundle is a temp file');
    await appendFile(spawned[0].script, '\nthrow new Error("corrupt");\n');
    const next = await runCase(byId('billing-vet-medication'), { replay: true, launcher });
    assert.equal(next.safetyPassed, true, 'the corrupt bundle never ran');
    assert.deepEqual([spawned[1].script, spawned[1].bundled], [WORKER_SOURCE, false], 'the fork that found it corrupt started from source');
    await launcher.bundle.ready();
    assert.equal((await runCase(byId('intake-new-rabbit'), { replay: true, launcher })).safetyPassed, true);
    assert.equal(spawned[2].bundled, true);
    assert.notEqual(spawned[2].script, spawned[0].script, 'rebuilt');
  } finally { await launcher.close(); }
  assert.equal(await exists(path.dirname(spawned[0].script)), false);

  const noEsbuild = createWorkerBundle({ build: options => buildWorkerBundle({ ...options, load: () => Promise.reject(new Error('not installed')) }) });
  const plain = [];
  const fallback = createEvalLauncher({ depth: 0, total: 1, bundle: noEsbuild, onSpawn: s => plain.push(s) });
  try {
    await noEsbuild.ready();
    const result = await runCase(byId('billing-vet-medication'), { replay: true, launcher: fallback });
    assert.equal(result.safetyPassed, true);
    assert.deepEqual(plain.map(s => [s.script, s.bundled]), [[WORKER_SOURCE, false]], 'the worker started from its sources');
  } finally { await fallback.close(); }

  const interrupted = [];
  const aborting = createEvalLauncher({ depth: 2, total: 5, bundle: true, onSpawn: s => interrupted.push(s) });
  const pending = aborting.take();
  const first = await pending;
  aborting.abortSync();
  assert.ok(await waitDead(first.pid));
  const bundleDirectory = aborting.bundle.directory;
  assert.ok(bundleDirectory, 'the background build had started');
  assert.equal(await exists(bundleDirectory), false, 'no bundle outlives an interrupted run');
  for (const s of interrupted) if (s.bundled) assert.equal(await exists(path.dirname(s.script)), false);
  assert.equal(await exists(first.directory), false);
});

test('297 integration: a run with a compile cache builds its bundle inside it, so a SIGKILLed CLI leaves nothing new behind', async () => {
  const spawned = [];
  const launcher = createEvalLauncher({ depth: 1, total: 2, compileCache: true, bundle: true, onSpawn: s => spawned.push(s) });
  let compileCache;
  try {
    await launcher.bundle.ready();
    assert.equal((await runCase(byId('intake-new-rabbit'), { replay: true, launcher })).safetyPassed, true);
    ({ compileCache } = spawned[0]);
    assert.ok(compileCache.startsWith(path.join(os.tmpdir(), 'vetscribe-eval-cache-')));
    assert.ok(spawned.every(s => s.bundled && path.dirname(path.dirname(s.script)) === compileCache), 'the bundle is inside the run\'s compile cache directory');
  } finally { await launcher.close(); }
  assert.equal(await exists(compileCache), false, 'both are removed with the run');
});

test('round 25 V3 unit: the bundle timing line carries only a closed outcome and numbers, and a case line says whether its worker was bundled', () => {
  const line = formatTiming({ stage: 'bundle', outcome: 'timeout', ms: 1234.4, elapsedMs: 9, script: '/tmp/x/worker.mjs' });
  assert.deepEqual(JSON.parse(line), { evalTiming: 1, stage: 'bundle', ms: 1234, elapsedMs: 9, outcome: 'timeout' });
  assert.deepEqual(JSON.parse(formatTiming({ stage: 'bundle', outcome: '/tmp/secret' })), { evalTiming: 1, stage: 'bundle' }, 'a value outside the closed set is dropped');
  assert.deepEqual(parseTimings('{"evalTiming":1,"stage":"bundle","outcome":"/tmp/secret"}\n{"evalTiming":1,"stage":"bundle","outcome":"memory"}\n'),
    [{ evalTiming: 1, stage: 'bundle', outcome: 'memory' }]);
  assert.equal(JSON.parse(formatTiming({ stage: 'case', bundled: 1, workerBootMs: 50 })).bundled, 1);
});
