// #298: with VET_EVAL_PREWARM unset, prewarmDepth() and the clinical launcher use the host rule (defaultPrewarm over
// availableParallelism() and the smaller of total and constrained memory); an explicit value still wins. The launcher test
// starts real single-use case workers (synthetic replay fixtures only) and counts how many were forked.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { defaultPrewarm, hostResources, prewarmDepth, PREWARM_FLAG } from '../lib/eval/workerPool.js';
import { createEvalLauncher, loadSuite, runCase } from '../lib/eval/runner.js';

const withoutPrewarm = () => { const { [PREWARM_FLAG]: _drop, ...env } = process.env; return env; };
const suite = await loadSuite();
const rabbit = structuredClone(suite.find(c => c.id === 'intake-new-rabbit'));

test('298 integration: prewarmDepth() with VET_EVAL_PREWARM unset applies the rule to this host', () => {
  const host = hostResources();
  assert.equal(host.cpus, os.availableParallelism());
  assert.ok(host.memory > 0 && host.memory <= os.totalmem());
  const constrained = process.constrainedMemory?.() ?? 0;
  if (constrained > 0 && constrained < os.totalmem()) assert.equal(host.memory, constrained);
  assert.equal(prewarmDepth({ env: withoutPrewarm() }), defaultPrewarm(host));
  assert.equal(prewarmDepth({ env: { ...withoutPrewarm(), [PREWARM_FLAG]: '' } }), defaultPrewarm(host));
});

test('298 integration: the clinical launcher forks the rule\'s number of spares when VET_EVAL_PREWARM is unset, and the explicit number when set', { timeout: 60000 }, async () => {
  const expected = defaultPrewarm(hostResources());
  for (const [env, depth] of [[withoutPrewarm(), expected], [{ ...withoutPrewarm(), [PREWARM_FLAG]: '1' }, 1]]) {
    const spawned = [];
    const launcher = createEvalLauncher({ env, total: 10, onSpawn: s => spawned.push(s) });
    try {
      const result = await runCase(rabbit, { replay: true, launcher });
      assert.equal(result.safetyPassed, true);
      assert.equal(spawned.length, 1 + depth, `the case worker and ${depth} spares (${PREWARM_FLAG}=${env[PREWARM_FLAG] ?? 'unset'})`);
    } finally { await launcher.close(); }
  }
});
