// #265: a bounded, named runner for the eval-replay CLI used by test/eval-replay.test.js.
// - one budget: every child deadline sits below the test timeout by a clean-up margin, so this runner's named error
//   always fires before node:test's anonymous "test timed out";
// - each child runs in its own process group, so a timeout also kills its forked per-case eval workers;
// - each child's TMPDIR is its own directory, removed with its report on every failure path.
import { spawn } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { parseTimings, describeStage } from '../../lib/eval/timings.js';

export class ReplayError extends Error {
  constructor(message, fields) { super(message); this.name = 'ReplayError'; Object.assign(this, fields); }
}

// overrideMs (VET_EVAL_REPLAY_BUDGET_MS, read only by the eval-replay test) can shrink the deadline, never extend it.
export function replayBudget({ testTimeoutMs, cleanupMarginMs, overrideMs }) {
  const ceiling = testTimeoutMs - cleanupMarginMs;
  if (!(cleanupMarginMs > 0) || !(ceiling > 0)) throw new Error('The replay test timeout must exceed its clean-up margin');
  if (overrideMs === undefined || overrideMs === '') return ceiling;
  const value = Number(overrideMs);
  if (!/^\d+$/.test(String(overrideMs)) || !Number.isSafeInteger(value) || value < 1) throw new Error('VET_EVAL_REPLAY_BUDGET_MS must be a positive integer');
  return Math.min(value, ceiling);
}

const tail = (text, lines = 20) => text.trimEnd().split('\n').slice(-lines).join('\n');

// #292: how runReplay contains its CLI on a platform. POSIX: the CLI leads its own process group (detached), a kill goes
// to the whole group (-pid), and the group is reaped after a clean exit. win32 has no process groups: only the CLI's PID.
export function replayProcessGroup(platform = process.platform) {
  const posix = platform !== 'win32';
  return { detached: posix, killTarget: pid => (posix ? -pid : pid), reapGroup: posix };
}

function killGroup(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try { process.kill(replayProcessGroup().killTarget(child.pid), 'SIGKILL'); }
  catch { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
}

// Windows limitation (#292 AC3). On win32 there is no process group, so a deadline or abort kills only the CLI, by its
// PID. Windows has no catchable SIGKILL or SIGTERM, so that kill is a hard kill: the CLI's own SIGINT/SIGTERM clean-up
// in scripts/eval.js (round 22 validation V1) never runs. Then:
// - the CLI's forked case workers are not killed and can outlive it. Each removes its own directory: a spare once its
//   IPC channel closes (even when the CLI dies just as the spare reports ready), and the running case's worker once its
//   case ends (seconds in a replay; a live case is no longer bounded by the case timeout, which the CLI enforced);
// - what is left is the run's `vetscribe-eval-cache-*` compile cache and at most one empty `vetscribe-eval-*` directory:
//   that of a spare the CLI was forking when it was killed (it creates the directory, then forks, one worker at a time);
// - Node's os.tmpdir() reads TEMP/TMP on Windows, not TMPDIR, so those directories are in %TEMP%, not in `tmpDir`;
//   removing `tmpDir` does not remove them;
// - the ReplayError message still says "its process group was killed".
// See "Platform notes" in docs/devops/eval-suite.md for what an operator should do. POSIX has none of these limits.
export async function runReplay({ label, command = process.execPath, args, env, deadlineMs, reportFile, tmpDir, signal }) {
  await mkdir(tmpDir, { recursive: true });
  const started = Date.now();
  let stdout = '', stderr = '';
  const child = spawn(command, args, { cwd: process.cwd(), detached: replayProcessGroup().detached, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, TMPDIR: tmpDir, VET_EVAL_TIMINGS: '1' } });
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  let stopped = null;
  const stop = kind => { if (!stopped) { stopped = kind; killGroup(child); } };
  const timer = setTimeout(() => stop('timeout'), deadlineMs);
  const onAbort = () => stop('aborted');
  if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true });
  const { code, signal: exitSignal, spawnError } = await new Promise(resolve => {
    child.once('error', error => resolve({ spawnError: error }));
    child.once('close', (exitCode, exitSignalName) => resolve({ code: exitCode, signal: exitSignalName }));
  });
  clearTimeout(timer);
  signal?.removeEventListener('abort', onAbort);
  // Also reap any worker still alive in the group after a clean exit of the CLI itself.
  if (!spawnError && replayProcessGroup().reapGroup) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already empty */ } }
  const elapsedMs = Date.now() - started;
  const timings = parseTimings(stderr);
  const stage = describeStage(timings);
  if (!stopped && !spawnError && code === 0) return { stdout, stderr, timings, elapsedMs };
  await rm(reportFile, { force: true });
  await rm(tmpDir, { recursive: true, force: true });
  const where = `after ${elapsedMs} ms; last stage: ${stage}`;
  if (stopped === 'timeout') throw new ReplayError(`Eval replay "${label}" exceeded its ${deadlineMs} ms deadline ${where}; its process group was killed and its temporary files removed`, { kind: 'timeout', label, stage, elapsedMs, deadlineMs });
  if (stopped === 'aborted') throw new ReplayError(`Eval replay "${label}" was cancelled ${where}; its process group was killed and its temporary files removed`, { kind: 'aborted', label, stage, elapsedMs });
  if (spawnError) throw new ReplayError(`Eval replay "${label}" could not start (${spawnError.code ?? 'error'})`, { kind: 'spawn', label, stage, elapsedMs });
  const how = exitSignal ? `was killed by ${exitSignal}` : `exited with code ${code}`;
  throw new ReplayError(`Eval replay "${label}" ${how} ${where}\n--- stdout (last lines) ---\n${tail(stdout)}`, { kind: 'exit', label, stage, elapsedMs, code, signal: exitSignal });
}

// Runs every replay at once. The first failure cancels the others, and all of them finish their clean-up before it is thrown.
export async function runReplays(specs, { signal } = {}) {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true });
  const settled = await Promise.allSettled(specs.map(spec => runReplay({ ...spec, signal: controller.signal })
    .catch(error => { controller.abort(); throw error; })));
  signal?.removeEventListener('abort', onAbort);
  const failures = settled.filter(s => s.status === 'rejected').map(s => s.reason);
  if (failures.length) throw failures.find(e => e.kind !== 'aborted') ?? failures[0];
  return settled.map(s => s.value);
}
