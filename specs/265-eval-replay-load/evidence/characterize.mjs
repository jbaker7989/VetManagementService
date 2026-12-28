// #265 characterisation, without changing production code: where does one replay spend its time?
// Prints only stage names and milliseconds (no case content). Run from the repository root.
import { performance } from 'node:perf_hooks';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const t0 = performance.now();
const startup = performance.now();
const ms = s => Math.round(performance.now() - s);
const bootStart = performance.now();
execFileSync(process.execPath, ['-e', '0']);
const bareNode = ms(bootStart);
const loadStart = performance.now();
execFileSync(process.execPath, ['--input-type=module', '-e', "await Promise.all(['./lib/store.js','./lib/tools.js','./lib/approvalGate.js','./lib/workflowAudit.js','./lib/eval/scorer.js','./lib/eval/diagnostics.js'].map(m => import(m)))"], { cwd: process.cwd() });
const workerModules = ms(loadStart);
const { loadSuite, runCase } = await import('../../../lib/eval/runner.js');
const { seedEvalClinic } = await import('../../../lib/eval/seed.js');
const runnerLoad = ms(startup);
const suite = await loadSuite();
let seed = 0, cases = 0;
for (const golden of suite) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vet-265-char-'));
  let s = performance.now(); await seedEvalClinic(dir, golden.seed); seed += performance.now() - s;
  await rm(dir, { recursive: true, force: true });
  s = performance.now(); await runCase(golden, { replay: true }); cases += performance.now() - s;
}
console.log(JSON.stringify({ load: os.loadavg().map(n => Math.round(n)), bareNodeSpawnMs: bareNode, workerModuleGraphSpawnMs: workerModules,
  runnerImportMs: runnerLoad, cases: suite.length, seedTotalMs: Math.round(seed), runCaseTotalMs: Math.round(cases),
  perCaseMs: Math.round(cases / suite.length), totalMs: ms(t0) }));
