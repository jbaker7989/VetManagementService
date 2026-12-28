// #251: pre-warmed, single-use eval case workers. Every case still gets a brand-new worker process and a brand-new temp
// directory (docs/devops/eval-suite.md: "Each case runs in its own worker process"); a worker is never given a second
// case. What moves is when the process is forked: up to `depth` spare workers start, and load their modules, while
// earlier cases run, so a case rarely waits for the ~2,300-module start-up of lib/tools.js and the agent SDK.
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

export const PREWARM_FLAG = 'VET_EVAL_PREWARM';
export const MAX_PREWARM = 8;

// #298: the default depth is a rule over the host, not a constant. Measured on r25/plan (specs/298-eval-prewarm-default):
// a case worker holds about 185 MB resident (median 169-192 MB, at most 220 MB) and the replay CLI itself up to 200 MB,
// so one replay peaks near REPLAY_BASE + (depth + 1) x WORKER (the running case plus its spares). Case 29 runs two
// replays at once. The default keeps one CPU for the running case, at most PREWARM_CPU_CAP spares (more did not shorten
// a replay), and two concurrent replays within MEMORY_SHARE of the host's memory.
export const PREWARM_CPU_CAP = 4;
export const WORKER_RSS_MB = 200;
export const REPLAY_BASE_RSS_MB = 200;
export const CONCURRENT_REPLAYS = 2;
export const MEMORY_SHARE = 0.25;
const MiB = 1024 ** 2;

// min(4, max(1, cpus - 1)), lowered (to 0 at the least) so that CONCURRENT_REPLAYS replays fit in MEMORY_SHARE of
// `memory` bytes. An unknown memory figure (0 or not a number) leaves the CPU rule alone.
export function defaultPrewarm({ cpus, memory }) {
  const usable = Number.isFinite(cpus) && cpus >= 1 ? Math.floor(cpus) : 1;
  const byCpu = Math.min(PREWARM_CPU_CAP, Math.max(1, usable - 1));
  if (!Number.isFinite(memory) || memory <= 0) return byCpu;
  const perReplayMb = memory * MEMORY_SHARE / CONCURRENT_REPLAYS / MiB;
  const byMemory = Math.floor((perReplayMb - REPLAY_BASE_RSS_MB) / WORKER_RSS_MB) - 1; // less the worker running its case
  return Math.max(0, Math.min(byCpu, byMemory));
}

// The CPUs this process may use (os.availableParallelism(), which follows the CPU affinity mask) and its memory: the
// smaller of the host's total and a cgroup limit (process.constrainedMemory(), 0 or a huge value when there is none).
export function hostResources({ os: system = os, constrainedMemory = process.constrainedMemory?.bind(process) } = {}) {
  const total = system.totalmem();
  const limit = constrainedMemory?.() ?? 0;
  return { cpus: system.availableParallelism(), memory: limit > 0 && limit < total ? limit : total };
}

// '' or unset: the host rule; '0' turns pre-warming off (one on-demand fork per case, as before #251); an explicit 0 to 8
// always wins over the rule.
export function prewarmDepth({ env = process.env, resources = hostResources } = {}) {
  const raw = env[PREWARM_FLAG];
  if (raw === undefined || raw === '') return defaultPrewarm(resources());
  if (!/^\d$/.test(raw) || Number(raw) > MAX_PREWARM) throw new Error(`${PREWARM_FLAG} must be an integer from 0 to ${MAX_PREWARM}`);
  return Number(raw);
}

// How many spares to start now: up to the depth, never more than the cases still to be handed out will use.
export function sparesToStart({ depth, remaining, spares }) {
  return Math.max(0, Math.min(depth, remaining) - spares);
}

// Hands out single-use slots in case order. `spawn()` resolves to a slot { exited, ready, dispose() }. A spare that died
// before it was given a case ran nothing, so it is disposed of and replaced by one fresh fork; a failing replacement is
// thrown to the case, which reports it. A slot that has been taken belongs to its case, which disposes of it.
// abortSync() (an interrupted run, round 22 validation V1) disposes of every slot still alive at once, taken or spare.
export function createCaseLauncher({ depth = 0, total = Infinity, spawn }) {
  const spares = [];
  const live = new Set(); // every spawned slot not yet disposed of
  let handedOut = 0;
  let closed = false;
  const track = pending => pending.then(slot => {
    live.add(slot);
    const { dispose, disposeSync } = slot;
    let disposed = false;
    slot.dispose = async () => { live.delete(slot); if (!disposed) { disposed = true; await dispose.call(slot); } };
    slot.disposeSync = () => { live.delete(slot); if (!disposed) { disposed = true; disposeSync?.call(slot); } };
    return slot;
  });
  const start = () => {
    const pending = track(spawn());
    pending.catch(() => {}); // observed when taken, or ignored by close()
    return pending;
  };
  const topUp = () => {
    for (let n = sparesToStart({ depth, remaining: total - handedOut, spares: spares.length }); n > 0; n--) spares.push(start());
  };
  const usable = async pending => {
    try {
      const slot = await pending;
      if (!slot.exited) return slot;
      await slot.dispose();
    } catch { /* the fork itself failed: replace it */ }
    return null;
  };
  return {
    async take() {
      if (closed) throw new Error('Eval case launcher is closed');
      handedOut++;
      const spare = spares.shift();
      const slot = spare ? await usable(spare) : null;
      const own = slot ? null : track(spawn()); // on demand, or the one replacement for a dead spare
      topUp();
      return slot ?? await own;
    },
    async close() {
      closed = true;
      await Promise.all(spares.splice(0).map(async pending => {
        try { await (await pending).dispose(); } catch { /* the fork failed: nothing to remove */ }
      }));
    },
    // Synchronous, for a signal handler that exits next: kills every live worker and removes its directory. A spare whose
    // fork is still pending is disposed of when it settles, if the process is still running then.
    abortSync() {
      closed = true;
      for (const pending of spares.splice(0)) pending.then(slot => slot.disposeSync(), () => {});
      for (const slot of [...live]) slot.disposeSync();
    },
  };
}

// One worker process in its own fresh temp directory. `environment(directory)` gives the worker's complete environment,
// `prepare(directory)` runs before the fork. The worker reports { ready: 1, bootMs } once its modules are loaded; any
// other message goes to slot.onMessage. dispose() kills the process if it is still running and removes the directory.
// The directory, `prepare` and the fork are synchronous (round 22 validation V1), so no signal handler can run between
// creating a worker's directory and its slot being tracked: an interrupted run then finds and removes every directory.
export async function spawnWorker({ script, args = [], cwd, environment, prepare, onSpawn }) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vetscribe-eval-'));
  let child;
  try {
    prepare?.(directory);
    child = fork(script, args, { cwd, env: environment(directory), stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  let markReady;
  const running = () => child.pid !== undefined && child.exitCode === null && child.signalCode === null;
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  const slot = { directory, child, pid: child.pid, readyAt: null, bootMs: null, onMessage: null,
    get exited() { return !running(); }, ready: new Promise(resolve => { markReady = resolve; }) };
  // Settles once: on exit, or on a process error (a failed fork, or a send to a worker that is gone), after which the
  // worker is killed so that nothing outlives its case.
  slot.exit = new Promise(resolve => {
    let settled = false;
    const done = outcome => { if (settled) return; settled = true; markReady(); resolve(outcome); };
    child.on('error', error => { try { child.kill('SIGKILL'); } catch { /* already gone */ } done({ error }); });
    exited.then(done);
  });
  child.on('message', message => {
    if (message?.ready === 1 && slot.readyAt === null) {
      slot.readyAt = performance.now();
      slot.bootMs = typeof message.bootMs === 'number' ? message.bootMs : null;
      markReady();
    } else slot.onMessage?.(message);
  });
  slot.dispose = async () => {
    if (running()) { try { child.kill('SIGKILL'); } catch { /* already gone */ } await exited; }
    await rm(directory, { recursive: true, force: true });
  };
  // For an interrupted run: SIGKILL without waiting for the exit, then remove the directory (retried while the dying
  // worker may still be closing files in it).
  slot.disposeSync = () => {
    if (running()) { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
    try { rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); } catch { /* best effort */ }
  };
  onSpawn?.(slot);
  return slot;
}

// One compile cache per run (Node's module.enableCompileCache directory), in the system temp directory, never in the
// repository; created on first use and removed by the returned release().
export function runCompileCache() {
  let pending;
  let created = null;
  return {
    directory: () => pending ??= Promise.resolve(created = mkdtempSync(path.join(os.tmpdir(), 'vetscribe-eval-cache-'))),
    async release() { if (pending) await rm(await pending.catch(() => null) ?? '', { recursive: true, force: true }); },
    releaseSync() { if (created) try { rmSync(created, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); } catch { /* best effort */ } },
  };
}
