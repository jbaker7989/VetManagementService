// #298: the default eval pre-warm depth is a rule over the host's CPUs and memory, not a constant. Each pre-warmed worker
// holds about 185 MB, and case 29 runs two replays at once, so the default must fit a small runner (GitHub's 4-vCPU,
// 16 GB ubuntu-latest). Pure functions with the host stubbed; no worker is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultPrewarm, hostResources, prewarmDepth, PREWARM_CPU_CAP, MAX_PREWARM, WORKER_RSS_MB, REPLAY_BASE_RSS_MB,
  CONCURRENT_REPLAYS, MEMORY_SHARE } from '../lib/eval/workerPool.js';

const GiB = 1024 ** 3;
const GB = 1e9;

test('298 unit: the default follows min(4, max(1, CPUs - 1)), capped so two concurrent replays stay within a quarter of memory', () => {
  assert.equal(PREWARM_CPU_CAP, 4);
  assert.equal(CONCURRENT_REPLAYS, 2, 'case 29 runs two replays at once');
  assert.equal(MEMORY_SHARE, 0.25);
  assert.ok(WORKER_RSS_MB >= 185 && WORKER_RSS_MB <= 256, 'the per-worker budget is at least the measured 185 MB');
  assert.ok(REPLAY_BASE_RSS_MB >= 150 && REPLAY_BASE_RSS_MB <= 256, 'the replay CLI itself is budgeted');
  // GitHub's ubuntu-latest: 4 vCPU and 16 GB (the kernel reports a little less than 16 GiB).
  assert.equal(defaultPrewarm({ cpus: 4, memory: 16 * GB }), 3, '4 vCPU, 16 GB: one CPU runs the case, three load spares');
  assert.equal(defaultPrewarm({ cpus: 4, memory: 15.6 * GiB }), 3);
  assert.equal(defaultPrewarm({ cpus: 2, memory: 8 * GiB }), 1, '2 CPUs');
  assert.equal(defaultPrewarm({ cpus: 10, memory: 16 * GiB }), 4, '10 CPUs: capped at 4');
  assert.equal(defaultPrewarm({ cpus: 64, memory: 1024 * GiB }), 4, 'very large hosts stay at 4');
  assert.equal(defaultPrewarm({ cpus: 1, memory: 16 * GiB }), 1, '1 CPU still pre-warms one spare');
  // Low-memory hosts: memory, not CPUs, decides.
  assert.equal(defaultPrewarm({ cpus: 4, memory: 6 * GiB }), 1, '6 GiB');
  assert.equal(defaultPrewarm({ cpus: 4, memory: 4 * GiB }), 0, '4 GiB: no spare, one on-demand worker per case');
  assert.equal(defaultPrewarm({ cpus: 8, memory: 1 * GiB }), 0, 'never negative');
});

test('298 unit: at the chosen default, two concurrent replays stay within a quarter of memory on every host above', () => {
  for (const host of [{ cpus: 4, memory: 16 * GB }, { cpus: 2, memory: 8 * GiB }, { cpus: 10, memory: 16 * GiB }, { cpus: 4, memory: 6 * GiB }, { cpus: 4, memory: 4 * GiB }]) {
    const depth = defaultPrewarm(host);
    const peakBytes = CONCURRENT_REPLAYS * (REPLAY_BASE_RSS_MB + (depth + 1) * WORKER_RSS_MB) * 1024 ** 2;
    assert.ok(peakBytes <= host.memory * MEMORY_SHARE, `${host.cpus} CPUs, ${host.memory} bytes: depth ${depth} peaks at ${peakBytes}`);
  }
});

test('298 unit: unknown or odd host figures fall back safely', () => {
  assert.equal(defaultPrewarm({ cpus: 0, memory: 16 * GiB }), 1, 'a CPU count below 1 counts as 1');
  assert.equal(defaultPrewarm({ cpus: Number.NaN, memory: 16 * GiB }), 1);
  assert.equal(defaultPrewarm({ cpus: 4.5, memory: 16 * GiB }), 3, 'a fractional count is floored');
  assert.equal(defaultPrewarm({ cpus: 4, memory: 0 }), 3, 'unknown memory: the CPU rule alone');
  assert.equal(defaultPrewarm({ cpus: 4, memory: Number.NaN }), 3);
  for (const depth of [0, 1, 2, 3, 4]) assert.ok(depth <= MAX_PREWARM);
});

test('298 unit: the host is read from availableParallelism() and the smaller of total and cgroup-constrained memory', () => {
  const os = { availableParallelism: () => 4, totalmem: () => 64 * GiB };
  assert.deepEqual(hostResources({ os, constrainedMemory: () => 0 }), { cpus: 4, memory: 64 * GiB }, 'no constraint: total memory');
  assert.deepEqual(hostResources({ os, constrainedMemory: () => 8 * GiB }), { cpus: 4, memory: 8 * GiB }, 'a container limit wins');
  assert.deepEqual(hostResources({ os, constrainedMemory: () => 2 ** 63 }), { cpus: 4, memory: 64 * GiB }, 'an "unlimited" cgroup value is ignored');
  assert.deepEqual(hostResources({ os, constrainedMemory: undefined }), { cpus: 4, memory: 64 * GiB }, 'a runtime without constrainedMemory');
});

test('298 unit: an explicit VET_EVAL_PREWARM from 0 to 8 overrides the rule, and invalid values are still refused', () => {
  const small = () => ({ cpus: 2, memory: 4 * GiB });
  const large = () => ({ cpus: 10, memory: 16 * GiB });
  assert.equal(prewarmDepth({ env: {}, resources: small }), 0);
  assert.equal(prewarmDepth({ env: { VET_EVAL_PREWARM: '' }, resources: () => ({ cpus: 4, memory: 16 * GB }) }), 3, 'empty means the default');
  assert.equal(prewarmDepth({ env: {}, resources: large }), 4);
  for (const value of ['0', '1', '4', '8']) {
    assert.equal(prewarmDepth({ env: { VET_EVAL_PREWARM: value }, resources: small }), Number(value), `explicit ${value} on a small host`);
    assert.equal(prewarmDepth({ env: { VET_EVAL_PREWARM: value }, resources: large }), Number(value), `explicit ${value} on a large host`);
  }
  let read = 0;
  prewarmDepth({ env: { VET_EVAL_PREWARM: '2' }, resources: () => { read++; return large(); } });
  assert.equal(read, 0, 'an explicit value does not read the host');
  for (const value of ['9', '-1', '1.5', 'abc', ' 2', '0x2', '10']) assert.throws(() => prewarmDepth({ env: { VET_EVAL_PREWARM: value }, resources: large }), /VET_EVAL_PREWARM must be an integer from 0 to 8/);
});
