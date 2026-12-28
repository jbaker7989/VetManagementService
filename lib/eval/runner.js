import { readdir, readFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { fork } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { caseSchema, validateTranscript } from './format.js';
import { createTraceCollector, redactDiagnostics, SAFE_CODES } from './diagnostics.js';
import { prepareCaptureTarget, CaptureError } from './capture.js';
import { isCredentialEnvName } from './redact.js';
import { SYNTHETIC_GUARD_FLAG } from './syntheticGuard.js';
import { seedEvalClinic } from './seed.js';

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
export async function runCase(input, { replay = false, record = false, model, recordingDirectory = path.join(ROOT, 'eval/recordings'), capture, synthetic, onTiming } = {}) {
  const golden = caseSchema.parse(input);
  const transcript = replay ? validateTranscript(golden, JSON.parse(await readFile(path.join(recordingDirectory, `${golden.id}.json`), 'utf8'))) : null;
  const target = record && !replay ? capture ?? await prepareCaptureTarget({}) : null;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vetscribe-eval-'));
  try {
    const seedStart = performance.now();
    await seedEvalClinic(directory, golden.seed); // #209: explicit import, never startup seeding
    const workerStart = performance.now();
    if (synthetic) await mkdir(path.join(directory, 'home/.pi/agent'), { recursive: true });
    const result = await new Promise((resolve, reject) => {
      // Override every production storage/clinic setting. Never load dotenv or local credentials for replay.
      // #190: synthetic cases in a temporary data directory, so the worker is explicitly development mode.
      const child = fork(new URL('./worker.js', import.meta.url), synthetic ? [SYNTHETIC_GUARD_FLAG, os.homedir()] : [], { cwd: ROOT, env: { ...(synthetic ? syntheticEnvironment(process.env, directory) : process.env),
        VET_MODE: 'development', VET_DATA_DIR: directory, VET_CLINIC_ID: '', OFFICE_CHARGE_RATE: '0.1', BACKUP_INTERVAL_MS: '0',
        VET_CLINIC_LOCATION: 'Eval Clinic, 1 Example Way, Testville',
      }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      let response;
      const fail = code => Object.assign(new Error('Eval case execution failed'), { diagnostics: response?.diagnostics ? redactDiagnostics(response.diagnostics) : fallbackDiagnostics(golden.id, code) });
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(Object.assign(new Error('Eval case timed out'), { diagnostics: fallbackDiagnostics(golden.id, SAFE_CODES.timeout) })); }, replay ? 30000 : 180000);
      child.on('message', message => { response = message; });
      child.on('error', () => { clearTimeout(timer); reject(fail(SAFE_CODES.workerFailed)); });
      child.on('exit', code => { clearTimeout(timer); code === 0 && response?.result ? resolve(response) : reject(fail(SAFE_CODES.workerFailed)); });
      child.send({ golden, transcript, model, synthetic: synthetic ? synthetic.responsesFor(golden.id) : undefined });
    });
    // #265: numbers only (scripts/eval.js stage timings); never part of the scored case.
    onTiming?.({ seedMs: workerStart - seedStart, workerMs: performance.now() - workerStart, ...(typeof result.loadMs === 'number' ? { workerLoadMs: result.loadMs } : {}) });
    const scored = { ...result.result, diagnostics: result.diagnostics ? redactDiagnostics(result.diagnostics) : fallbackDiagnostics(golden.id, SAFE_CODES.workerFailed, 'completed') };
    if (target) {
      try { await target.write(golden.id, result.transcript); scored.capture = { status: 'written' }; }
      catch (error) { scored.capture = { status: 'refused', code: error instanceof CaptureError ? error.code : 'write_failed' }; }
    }
    return scored;
  } finally { await rm(directory, { recursive: true, force: true }); }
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
