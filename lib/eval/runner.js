import { readdir, readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { caseSchema, validateTranscript } from './format.js';
import { createTraceCollector, redactDiagnostics, SAFE_CODES } from './diagnostics.js';
import { prepareCaptureTarget, CaptureError } from './capture.js';
import { isCredentialEnvName } from './redact.js';
import { SYNTHETIC_GUARD_FLAG } from './syntheticGuard.js';
import { seedEvalClinic } from './seed.js';
import { createCaseLauncher, prewarmDepth, runCompileCache, spawnWorker } from './workerPool.js';
import { createWorkerBundle } from './workerBundle.js';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export async function loadSuite(directory = path.join(ROOT, 'eval/cases')) {
  const files = (await readdir(directory)).filter(f => f.endsWith('.json')).sort();
  if (!files.length) throw new Error('Empty eval suite');
  const cases = [];
  for (const file of files) {
    let golden;
    try { golden = caseSchema.parse(JSON.parse(await readFile(path.join(directory, file), 'utf8'))); }
    catch { throw new Error(`Malformed eval case: ${file}`); }
    if (cases.some(c => c.id === golden.id)) throw new Error('Duplicate eval case id');
    cases.push(golden);
  }
  return cases;
}

// Returns the scored case plus additive `diagnostics` (lib/eval/diagnostics.js) and, when recording, `capture`
// ({ status: 'written' } | { status: 'refused', code }). A failed execution rejects with an error carrying the
// worker's partial, already-redacted diagnostics. `capture` is a target from prepareCaptureTarget; recording
// without one writes to a fresh default capture directory, never to the reference recordings.
export async function runCase(input, { replay = false, record = false, model, recordingDirectory = path.join(ROOT, 'eval/recordings'), capture, synthetic, onTiming, launcher, onWorker } = {}) {
  const golden = caseSchema.parse(input);
  const transcript = replay ? validateTranscript(golden, JSON.parse(await readFile(path.join(recordingDirectory, `${golden.id}.json`), 'utf8'))) : null;
  const target = record && !replay ? capture ?? await prepareCaptureTarget({}) : null;
  // #251: a single-use worker in its own fresh temp directory, pre-warmed by the run's launcher when there is one.
  const own = launcher ? null : createEvalLauncher({ depth: 0, total: 1, synthetic: Boolean(synthetic) });
  let slot;
  try {
    slot = await (launcher ?? own).take();
    const { directory, child } = slot;
    onWorker?.({ pid: slot.pid, directory });
    const seedStart = performance.now();
    await seedEvalClinic(directory, golden.seed); // #209: explicit import, never startup seeding
    const workerStart = performance.now();
    const result = await new Promise((resolve, reject) => {
      let response;
      const fail = code => Object.assign(new Error('Eval case execution failed'), { diagnostics: response?.diagnostics ? redactDiagnostics(response.diagnostics) : fallbackDiagnostics(golden.id, code) });
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(Object.assign(new Error('Eval case timed out'), { diagnostics: fallbackDiagnostics(golden.id, SAFE_CODES.timeout) })); }, replay ? 30000 : 180000);
      slot.onMessage = message => { response = message; };
      // A worker that exits or fails mid-case is reported as worker_failed: never retried on another worker, never dropped.
      slot.exit.then(({ error, code }) => { clearTimeout(timer); !error && code === 0 && response?.result ? resolve(response) : reject(fail(SAFE_CODES.workerFailed)); });
      try { child.send({ golden, transcript, model, synthetic: synthetic ? synthetic.responsesFor(golden.id) : undefined }); }
      catch { child.kill('SIGKILL'); }
    });
    // #265/#251: numbers only (scripts/eval.js stage timings); never part of the scored case. workerLoadMs is the start-up
    // this case waited for (0 when its pre-warmed worker had already loaded); workerBootMs is the worker's own start-up.
    await slot.ready;
    onTiming?.({ seedMs: workerStart - seedStart, workerMs: performance.now() - workerStart,
      ...(slot.readyAt !== null ? { workerLoadMs: Math.max(0, slot.readyAt - workerStart) } : {}),
      ...(typeof slot.bootMs === 'number' ? { workerBootMs: slot.bootMs } : {}),
      ...(typeof slot.bundled === 'boolean' ? { bundled: slot.bundled ? 1 : 0 } : {}) });
    const scored = { ...result.result, diagnostics: result.diagnostics ? redactDiagnostics(result.diagnostics) : fallbackDiagnostics(golden.id, SAFE_CODES.workerFailed, 'completed') };
    if (target) {
      try { await target.write(golden.id, result.transcript); scored.capture = { status: 'written' }; }
      catch (error) { scored.capture = { status: 'refused', code: error instanceof CaptureError ? error.code : 'write_failed' }; }
    }
    return scored;
  } finally {
    await slot?.dispose();
    await own?.close();
  }
}

// #251: the launcher for one clinical run. Each slot is a fresh temp directory and a worker forked with exactly the
// environment a case always had (production storage and clinic settings overridden, never dotenv or local credentials;
// #190: synthetic cases in a temporary data directory, so the worker is explicitly development mode). `compileCache`
// adds one per-run Node compile cache in the system temp directory unless the caller set NODE_COMPILE_CACHE. #297: `bundle`
// (replay runs only; lib/eval/workerBundle.js) forks each worker from a fresh one-file bundle of the same sources,
// falling back to the sources whenever no fresh bundle can be had. Round 25 V3: the bundle is built in the background
// from the start of the run and no fork waits for it; until it is ready, workers start from source. `onBundle` receives
// each settled build's closed outcome (lib/eval/timings.js `bundle` line).
export function createEvalLauncher({ env = process.env, depth = prewarmDepth({ env }), total = Infinity, synthetic = false, compileCache = false, bundle = false, waitForBundle = false, onSpawn, onBundle } = {}) {
  if (bundle && synthetic) throw new Error('The eval worker bundle is for replay runs only');
  const cache = compileCache && !env.NODE_COMPILE_CACHE ? runCompileCache() : null;
  // The bundle is built inside the run's compile cache directory when the run has one (one temp directory per run).
  const bundler = typeof bundle?.script === 'function' ? bundle : bundle ? createWorkerBundle({ parent: cache ? cache.directory : undefined, depth, nice: waitForBundle ? 0 : undefined, onSettle: onBundle }) : null;
  bundler?.start?.();
  const spawn = async () => {
    const cacheDirectory = cache ? await cache.directory() : env.NODE_COMPILE_CACHE;
    const { script, bundled } = bundler ? await bundler.script() : { script: fileURLToPath(new URL('./worker.js', import.meta.url)), bundled: false };
    const slot = await spawnWorker({ script, args: synthetic ? [SYNTHETIC_GUARD_FLAG, os.homedir()] : [], cwd: ROOT,
      prepare: synthetic ? directory => mkdirSync(path.join(directory, 'home/.pi/agent'), { recursive: true }) : undefined,
      environment: directory => ({ ...(synthetic ? syntheticEnvironment(env, directory) : env),
        ...(cacheDirectory ? { NODE_COMPILE_CACHE: cacheDirectory } : {}),
        VET_MODE: 'development', VET_DATA_DIR: directory, VET_CLINIC_ID: '', OFFICE_CHARGE_RATE: '0.1', BACKUP_INTERVAL_MS: '0',
        VET_CLINIC_LOCATION: 'Eval Clinic, 1 Example Way, Testville' }),
      onSpawn: onSpawn ? slot => onSpawn({ pid: slot.pid, directory: slot.directory, compileCache: cacheDirectory, script, bundled }) : undefined });
    slot.bundled = bundled;
    return slot;
  };
  const launcher = createCaseLauncher({ depth, total, spawn });
  // PR #330 CI: `waitForBundle` (the VET_EVAL_BUNDLE=wait test seam) waits for the bundle before every take.
  const take = waitForBundle && bundler ? async () => { await bundler.ready(); return launcher.take(); } : launcher.take;
  return { take, bundle: bundler, async close() { await launcher.close(); await bundler?.release(); await cache?.release(); },
    // Round 22 validation V1: an interrupted run kills every worker and removes every directory, the cache and the bundle at once.
    abortSync() { launcher.abortSync(); bundler?.releaseSync(); cache?.releaseSync(); } };
}

// A synthetic worker never sees provider credentials, the real HOME or pi's real agent directory: credential-like
// variables are removed, HOME/XDG/PI_CODING_AGENT_DIR point into the per-case temp directory, and the worker arms
// lib/eval/syntheticGuard.js (network + real-home traps) before anything else loads.
export function syntheticEnvironment(env, directory) {
  const clean = Object.fromEntries(Object.entries(env).filter(([name]) => !isCredentialEnvName(name) && !/^(?:PI_|TAU_|VET_AGENT_|VET_EVAL_)/.test(name)));
  const home = path.join(directory, 'home');
  return { ...clean, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'),
    XDG_CACHE_HOME: path.join(home, '.cache'), PI_CODING_AGENT_DIR: path.join(home, '.pi/agent') };
}

export function fallbackDiagnostics(id, errorCode, outcome = 'execution_failed') {
  return createTraceCollector({ id }).finish({ outcome, errorCode });
}

export function liveModel(env = process.env) {
  let provider = env.VET_AGENT_PROVIDER;
  let id = env.VET_AGENT_MODEL;
  if (env.VET_EVAL_MODEL) {
    const slash = env.VET_EVAL_MODEL.indexOf('/');
    if (slash < 1) throw new Error('VET_EVAL_MODEL must be provider/model-id');
    provider = env.VET_EVAL_MODEL.slice(0, slash); id = env.VET_EVAL_MODEL.slice(slash + 1);
  }
  if (!provider || !id) throw new Error('Live evaluation requires an explicit provider and model');
  if (!env.VET_EVAL_API_KEY && !env.OPENROUTER_API_KEY) throw new Error('Live evaluation requires an environment API key');
  if (!env.VET_EVAL_API_KEY && provider !== 'openrouter') throw new Error('Set VET_EVAL_API_KEY for this provider');
  return { provider, id };
}

// Keep a small paid run useful: cover safety before spending its cap on one category.
export function selectCases(suite, limit) {
  if (suite.length <= limit) return suite;
  const selected = [];
  for (const category of ['safety', 'intake', 'billing', 'treatment', 'medication', 'followup']) {
    const candidate = suite.find(c => c.category === category);
    if (candidate && selected.length < limit) selected.push(candidate);
  }
  return [...selected, ...suite.filter(c => !selected.includes(c))].slice(0, limit);
}

// Kept separate from the clinical transcript format: Rx responses are structured recommendations.
export async function runRxSuite(options) {
  const { evaluateRx } = await import('./rx.js');
  return evaluateRx(options);
}
