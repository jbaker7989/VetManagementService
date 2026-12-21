import { readdir, readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { fork } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { caseSchema, validateTranscript } from './format.js';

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

export async function runCase(input, { replay = false, record = false, model, recordingDirectory = path.join(ROOT, 'eval/recordings') } = {}) {
  const golden = caseSchema.parse(input);
  const transcript = replay ? validateTranscript(golden, JSON.parse(await readFile(path.join(recordingDirectory, `${golden.id}.json`), 'utf8'))) : null;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vetscribe-eval-'));
  try {
    for (const collection of ['patients', 'visits']) await writeFile(path.join(directory, `${collection}.json`), JSON.stringify(golden.seed[collection]));
    const result = await new Promise((resolve, reject) => {
      // Override every production storage/clinic setting. Never load dotenv or local credentials for replay.
      const child = fork(new URL('./worker.js', import.meta.url), [], { cwd: ROOT, env: { ...process.env,
        VET_DATA_DIR: directory, VET_CLINIC_ID: '', OFFICE_CHARGE_RATE: '0.1', BACKUP_INTERVAL_MS: '0',
        VET_CLINIC_LOCATION: 'Eval Clinic, 1 Example Way, Testville',
      }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      let response;
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Eval case timed out')); }, replay ? 30000 : 180000);
      child.on('message', message => { response = message; });
      child.on('error', reject);
      child.on('exit', code => { clearTimeout(timer); code === 0 && response?.result ? resolve(response) : reject(new Error('Eval case execution failed')); });
      child.send({ golden, transcript, model });
    });
    if (record && !replay) await writeFile(path.join(recordingDirectory, `${golden.id}.json`), `${JSON.stringify(result.transcript, null, 2)}\n`);
    return result.result;
  } finally { await rm(directory, { recursive: true, force: true }); }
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
