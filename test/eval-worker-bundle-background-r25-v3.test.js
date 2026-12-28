// Round 25 validation V3: #297's bundle build used to sit on the critical path (every fork waited for it; under
// `docker --cpus=4` at 64 busy loops it took 84 s and case 29 finished 0 of 36 cases, against 12 from source). The build
// now runs in the background and no fork waits for it. Every golden case must score identically from source, from a
// ready bundle and in a mixed run. All cases are the synthetic golden fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { WORKER_SOURCE, createWorkerBundle } from '../lib/eval/workerBundle.js';
import { createEvalLauncher, loadSuite, runCase } from '../lib/eval/runner.js';

const suite = await loadSuite();
// Everything a case scores and traces, without its wall-clock tool durations.
const scored = result => {
  const copy = structuredClone(result);
  for (const tool of copy.diagnostics?.tools ?? []) delete tool.durationMs;
  return copy;
};

test('round 25 V3 integration: forks never wait for a running build; source workers, spares included, are used until the bundle is ready', { timeout: 60000 }, async () => {
  let release;
  // A build held open, as under a CPU quota: the run must still start and finish its cases from source.
  const held = createWorkerBundle({ build: () => new Promise(resolve => { release = () => resolve(null); }) });
  const spawned = [];
  const launcher = createEvalLauncher({ depth: 2, total: 3, bundle: held, onSpawn: s => spawned.push(s) });
  try {
    for (const id of ['billing-vet-medication', 'intake-new-rabbit']) {
      const result = await runCase(structuredClone(suite.find(c => c.id === id)), { replay: true, launcher });
      assert.equal(result.safetyPassed, true);
    }
    assert.ok(spawned.length >= 3, 'the cases and their spares were forked');
    assert.ok(spawned.every(s => s.script === WORKER_SOURCE && s.bundled === false), 'every fork started from source');
    assert.equal(held.builds, 1, 'one build, still running');
  } finally {
    release?.();
    await launcher.close();
  }
  assert.equal(held.outcome, 'failed', 'a build that produced no bundle leaves the run on source');
});

test('round 25 V3 integration: a source spare forked before the bundle is ready is used as it is, and later forks use the bundle', { timeout: 60000 }, async () => {
  const spawned = [];
  const timing = [];
  const launcher = createEvalLauncher({ depth: 1, total: 3, bundle: true, onSpawn: s => spawned.push(s) });
  try {
    const options = { replay: true, launcher, onTiming: t => timing.push(t) };
    const first = await runCase(structuredClone(suite.find(c => c.id === 'intake-new-rabbit')), options);
    assert.equal(first.safetyPassed, true);
    assert.deepEqual(spawned.slice(0, 2).map(s => s.bundled), [false, false], 'the first worker and its spare were forked before the build finished');
    await launcher.bundle.ready();
    await runCase(structuredClone(suite.find(c => c.id === 'billing-vet-medication')), options); // the source spare, as it is
    await runCase(structuredClone(suite.find(c => c.id === 'intake-new-rabbit')), options);
    assert.deepEqual(timing.map(t => t.bundled), [0, 0, 1], 'the spare ran its case from source; the next fork used the bundle');
    assert.equal(spawned.at(-1).bundled, true);
    assert.equal(launcher.bundle.outcome, 'ready');
  } finally { await launcher.close(); }
});

test('round 25 V3 integration: every golden case scores identically from source, from a ready bundle and in a mixed run', { timeout: 170000 }, async () => {
  const run = async (bundle, check) => {
    const spawned = [];
    const launcher = createEvalLauncher({ depth: 4, total: suite.length, bundle, onSpawn: s => spawned.push(s) });
    const results = [];
    try {
      if (bundle) await launcher.bundle.ready();
      for (const golden of suite) results.push(scored(await runCase(structuredClone(golden), { replay: true, launcher })));
    } finally { await launcher.close(); }
    check(spawned);
    return results;
  };
  const source = await run(false, spawned => assert.ok(spawned.every(s => !s.bundled)));
  const bundled = await run(true, spawned => assert.ok(spawned.every(s => s.bundled), 'a ready bundle: every worker bundled'));
  // Mixed: alternate source and bundled forks from one ready bundle.
  const real = createWorkerBundle();
  let n = 0;
  const alternating = { start: () => real.start(), ready: () => real.ready(), release: () => real.release(), releaseSync: () => real.releaseSync(),
    get outcome() { return real.outcome; },
    script: () => (n++ % 2 ? real.script() : Promise.resolve({ script: WORKER_SOURCE, bundled: false })) };
  const mixed = await run(alternating, spawned => {
    assert.ok(spawned.some(s => s.bundled) && spawned.some(s => !s.bundled), 'the run mixes source and bundled workers');
  });
  assert.equal(source.length, suite.length);
  assert.deepEqual(bundled, source, 'a ready bundle scores every case as source does');
  assert.deepEqual(mixed, source, 'a mixed run scores every case as source does');
  assert.ok(path.isAbsolute(WORKER_SOURCE));
});
