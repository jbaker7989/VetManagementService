// #297: replay case workers fork from one per-run bundle of the worker's sources (lib/eval/workerBundle.js), so each
// worker links one module instead of ~2,300. Every case still gets its own single-use process and directory; a corrupt,
// stale or unbuildable bundle is rebuilt or falls back to the sources. All cases are the synthetic golden fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { access, appendFile, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BUNDLE_FLAG, MAX_BUILDS, WORKER_SOURCE, bundleState, bundleWanted, buildWorkerBundle, createWorkerBundle, unsupportedInputs, withOwnLocation } from '../lib/eval/workerBundle.js';
import { createEvalLauncher, loadSuite, runCase } from '../lib/eval/runner.js';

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
  const first = await bundler.script();
  assert.equal(first.bundled, true);
  assert.ok(first.script.startsWith(path.join(os.tmpdir(), 'vetscribe-eval-bundle-')), 'the bundle lives in the system temp directory');
  assert.deepEqual((await Promise.all([bundler.script(), bundler.script()])).map(s => s.script), [first.script, first.script], 'fresh: reused, never rebuilt');
  assert.equal(bundler.builds, 1);
  states.push('stale'); // the next check finds an input changed
  const rebuilt = await bundler.script();
  assert.equal(rebuilt.bundled, true);
  assert.notEqual(rebuilt.script, first.script, 'a rebuild writes a new file; a running worker keeps its own');
  states.push('corrupt');
  assert.equal((await bundler.script()).script.endsWith('worker-3.mjs'), true);
  states.push('stale');
  assert.deepEqual(await bundler.script(), { script: WORKER_SOURCE, bundled: false }, `after ${MAX_BUILDS} builds a changing run starts from source`);
  assert.deepEqual(built, ['worker-1.mjs', 'worker-2.mjs', 'worker-3.mjs']);
  const directory = bundler.directory;
  assert.ok(await exists(directory));
  await bundler.release();
  assert.equal(await exists(directory), false, 'released with the run');

  const failing = createWorkerBundle({ build: () => Promise.resolve(null) });
  assert.deepEqual(await failing.script(), { script: WORKER_SOURCE, bundled: false }, 'no bundle: the sources');
  assert.deepEqual(await failing.script(), { script: WORKER_SOURCE, bundled: false });
  assert.equal(failing.builds, 1, 'a failed build is not retried for every case');
  await failing.release();

  const released = createWorkerBundle({ build: fakeBuild });
  released.releaseSync();
  assert.deepEqual(await released.script(), { script: WORKER_SOURCE, bundled: false }, 'nothing is built after an interrupted run');
  assert.equal(released.directory, null);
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
    assert.equal((await runCase(byId('intake-new-rabbit'), { replay: true, launcher })).safetyPassed, true);
    // Only ever corrupt the run's own bundle in the system temp directory, never a source file.
    assert.equal(spawned[0].bundled, true, 'the first worker started from the bundle');
    assert.ok(spawned[0].script !== WORKER_SOURCE && path.resolve(spawned[0].script).startsWith(path.resolve(os.tmpdir()) + path.sep), 'the bundle is a temp file');
    await appendFile(spawned[0].script, '\nthrow new Error("corrupt");\n');
    const next = await runCase(byId('billing-vet-medication'), { replay: true, launcher });
    assert.equal(next.safetyPassed, true, 'the corrupt bundle never ran');
    assert.equal(spawned[1].bundled, true);
    assert.notEqual(spawned[1].script, spawned[0].script, 'rebuilt');
  } finally { await launcher.close(); }
  assert.equal(await exists(path.dirname(spawned[0].script)), false);

  const noEsbuild = createWorkerBundle({ build: options => buildWorkerBundle({ ...options, load: () => Promise.reject(new Error('not installed')) }) });
  const plain = [];
  const fallback = createEvalLauncher({ depth: 0, total: 1, bundle: noEsbuild, onSpawn: s => plain.push(s) });
  try {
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
  for (const s of interrupted) assert.equal(await exists(path.dirname(s.script)), false, 'no bundle outlives an interrupted run');
  assert.equal(await exists(first.directory), false);
});

test('297 integration: a run with a compile cache builds its bundle inside it, so a SIGKILLed CLI leaves nothing new behind', async () => {
  const spawned = [];
  const launcher = createEvalLauncher({ depth: 1, total: 2, compileCache: true, bundle: true, onSpawn: s => spawned.push(s) });
  let compileCache;
  try {
    assert.equal((await runCase(byId('intake-new-rabbit'), { replay: true, launcher })).safetyPassed, true);
    ({ compileCache } = spawned[0]);
    assert.ok(compileCache.startsWith(path.join(os.tmpdir(), 'vetscribe-eval-cache-')));
    assert.ok(spawned.every(s => s.bundled && path.dirname(path.dirname(s.script)) === compileCache), 'the bundle is inside the run\'s compile cache directory');
  } finally { await launcher.close(); }
  assert.equal(await exists(compileCache), false, 'both are removed with the run');
});
