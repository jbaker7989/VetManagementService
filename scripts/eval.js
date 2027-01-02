import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { loadSuite, runCase, ROOT, liveModel, selectCases, fallbackDiagnostics, createEvalLauncher } from '../lib/eval/runner.js';
import { prewarmDepth } from '../lib/eval/workerPool.js';
import { bundleWaits, bundleWanted } from '../lib/eval/workerBundle.js';
import { configuredModels } from '../lib/agentModel.js';
import { clinicalReportFields, clinicalReportHash } from '../lib/eval/clinicalReport.js';
import { evaluateRx, writeRxReport } from '../lib/eval/rx.js';
import { summarize } from '../lib/eval/scorer.js';
import { BOUNDS, DIAGNOSTICS_VERSION, SAFE_CODES, summaryLine } from '../lib/eval/diagnostics.js';
import { prepareCaptureTarget, CaptureError } from '../lib/eval/capture.js';
import { loadSyntheticScript, SYNTHETIC_MODEL } from '../lib/eval/synthetic.js';
import { createTimings } from '../lib/eval/timings.js';
import { SPECIALIST_SUITES } from '../lib/eval/specialists/index.js';
import { performance } from 'node:perf_hooks';

const FLAGS = { '--record-report': 'recordReport', '--replay': 'replay', '--record': 'record', '--overwrite': 'overwrite', '--clinic-catalog': 'clinicCatalog' };
const VALUES = ['--suite', '--report', '--baseline', '--cases', '--thresholds', '--record-dir', '--recordings', '--synthetic'];

export async function main(args = process.argv.slice(2)) {
  const options = { replay: false, record: false, overwrite: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (Object.hasOwn(FLAGS, arg)) options[FLAGS[arg]] = true;
    else if (VALUES.includes(arg) && args[i + 1]) options[arg.slice(2)] = args[++i];
    else throw new Error('Unknown or incomplete eval option');
  }
  if (options.replay && options.record) throw new Error('--record requires live mode');
  if ((options.overwrite || options['record-dir']) && !options.record) throw new Error('--overwrite and --record-dir require --record');
  if (options.recordings && !options.replay) throw new Error('--recordings requires --replay');
  // #163: a draft agent's suite id is its agent id (lib/eval/specialists/index.js).
  const specialist = Boolean(options.suite) && Object.hasOwn(SPECIALIST_SUITES, options.suite);
  if (options.synthetic && (options.replay || (options.suite && !specialist) || options.recordReport)) throw new Error('--synthetic is a clinical or specialist live-path harness only');
  if (options.suite && options.suite !== 'rx' && !specialist) throw new Error('Unknown eval suite');
  if (options.clinicCatalog && !specialist) throw new Error('--clinic-catalog is for live specialist suites');
  if (specialist) return specialistMain(options);
  if (options.recordReport && (options.replay || options.suite !== 'rx')) throw new Error('--record-report requires live Rx mode');
  if (options.suite === 'rx') {
    if (options.cases || options.thresholds || options.baseline) throw new Error('Rx gate evaluations require the complete fixed suite');
    const model = options.replay ? { provider: 'none', id: 'reference-replay' } : liveModel();
    if (!options.replay) {
      // #214: any configured model; each model's report is evidence for that model only.
      if (!configuredModels().some(pin => pin.provider === model.provider && pin.id === model.id)) throw new Error('Rx live evaluation must use a configured model');
    }
    if (options.recordings) throw new Error('Rx replay uses the fixed reference recordings');
    // Refuse unsafe capture destinations before any (paid) model request.
    const capture = options.record ? await prepareCaptureTarget({ directory: options['record-dir'], overwrite: options.overwrite, suite: 'rx' }) : undefined;
    const report = await evaluateRx({ ...options, model, capture });
    const file = await writeRxReport(report, options.report);
    console.log(`${report.totals.passed ? 'PASS' : 'FAIL'}: Rx ${report.cases.length} cases; ${JSON.stringify(report.totals)}`);
    console.log(`Report: ${file}`);
    if (capture) {
      for (const refused of report.captures.refused) console.log(`Capture refused: ${refused.id} (${refused.code})`);
      console.log(`Captures: ${capture.directory}`);
    }
    if (options.recordReport) {
      if (!report.totals.passed) throw new Error('Cannot record a failing report');
      // Only this explicit CLI option opens the operator-selected clinic store.
      const { createStore } = await import('../lib/store.js');
      const { recordRxReport } = await import('../lib/rx/enablement.js');
      const { createClinicIdentity } = await import('../lib/clinicIdentity.js');
      const dir = process.env.VET_DATA_DIR;
      if (!dir || !path.isAbsolute(dir)) throw new Error('Recording requires absolute VET_DATA_DIR');
      const store = createStore({ patientsPath: path.join(dir, 'patients.json'), visitsPath: path.join(dir, 'visits.json') });
      try {
        await store.checkReady();
        const clinicId = createClinicIdentity(process.env).clinicId;
        if (clinicId) await store.bindClinic(clinicId);
        await recordRxReport({ store, report, actor: { type: 'system', id: 'rx-eval', clinicId, role: null } });
      } finally { await store.close(); }
    }
    process.exitCode = report.totals.passed && !report.captures?.refused.length ? 0 : 1;
    return report;
  }
  // #265: VET_EVAL_TIMINGS=1 writes content-free stage timings to stderr (lib/eval/timings.js).
  const timings = createTimings();
  timings.mark('modules-loaded');
  const depth = prewarmDepth(); // #251: refuse a bad VET_EVAL_PREWARM before any case or model request
  bundleWanted({ replay: options.replay }); // #297: and a bad VET_EVAL_BUNDLE
  const synthetic = options.synthetic ? await loadSyntheticScript(options.synthetic) : undefined;
  const model = options.replay ? { provider: 'none', id: 'reference-replay' } : synthetic ? { ...SYNTHETIC_MODEL } : liveModel();
  const limit = process.env.EVAL_MAX_CASES === undefined || process.env.EVAL_MAX_CASES === '' ? Infinity : Number(process.env.EVAL_MAX_CASES);
  if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error('EVAL_MAX_CASES must be a positive integer');
  const suite = selectCases(await loadSuite(options.cases), limit);
  timings.mark('cases-loaded', { of: suite.length, prewarm: depth }); // #298: the depth this run chose
  const thresholds = JSON.parse(await readFile(options.thresholds ?? path.join(ROOT, 'eval/thresholds.json'), 'utf8'));
  summarize([], thresholds); // Validate before starting any model requests.
  // Refuse unsafe capture destinations before any (paid) model request.
  const capture = options.record ? await prepareCaptureTarget({ directory: options['record-dir'], overwrite: options.overwrite, suite: 'clinical' }) : undefined;
  const cases = [];
  const diagnostics = [];
  const captures = capture ? { kind: capture.kind, written: [], refused: [] } : undefined;
  // #251: single-use case workers, up to `depth` of them forked ahead of their case; one compile cache for the run.
  // #297: a replay run forks its workers from one per-run bundle of the worker's sources (VET_EVAL_BUNDLE=0 turns it off).
  // Round 25 V3: built in the background; the `bundle` timing line records its one closed outcome when the run ends.
  const launcher = createEvalLauncher({ depth, total: suite.length, synthetic: Boolean(synthetic), compileCache: true, bundle: bundleWanted({ replay: options.replay }),
    waitForBundle: options.replay && bundleWaits(), onBundle: ({ outcome, ms }) => timings.mark('bundle', { outcome, ms }) });
  // Round 22 validation V1: Ctrl-C (SIGINT to the process group) or SIGTERM kills every case worker and removes every case
  // directory and the compile cache before exiting 130 or 143; an interrupted run writes no report.
  // #292: this runs only for a signal Node delivers. On Windows that is a console Ctrl-C (SIGINT); SIGTERM from another
  // process, or any kill (runReplay's on Windows included), terminates the CLI without it. See docs/devops/eval-suite.md.
  const interrupted = signal => { launcher.abortSync(); process.exit(signal === 'SIGINT' ? 130 : 143); };
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  try {
    for (const [index, golden] of suite.entries()) {
      const caseStart = performance.now();
      let caseTiming = {};
      try {
        const { diagnostics: trace, capture: captured, ...score } = await runCase(golden, { ...options, model, capture, synthetic, launcher,
          onTiming: timing => { caseTiming = timing; },
          ...(options.recordings ? { recordingDirectory: path.resolve(options.recordings) } : {}) });
        cases.push(score);
        diagnostics.push(trace);
        if (captured?.status === 'written') captures.written.push(golden.id);
        else if (captured) captures.refused.push({ id: golden.id, code: captured.code });
      } catch (error) {
        cases.push({ id: golden.id, category: golden.category, fields: [], safetyPassed: false, safety: ['execution-error'], toolsPassed: false, error: 'Case execution failed' });
        diagnostics.push(error?.diagnostics ?? fallbackDiagnostics(golden.id, SAFE_CODES.executionFailed));
      }
      timings.mark('case', { ...caseTiming, index: index + 1, of: suite.length, ms: performance.now() - caseStart });
    }
  } finally {
    process.off('SIGINT', interrupted);
    process.off('SIGTERM', interrupted);
    await launcher.close();
  }
  const report = { version: 1, date: new Date().toISOString(), mode: options.replay ? 'replay' : synthetic ? 'synthetic' : 'live', model, thresholds,
    cases, totals: summarize(cases, thresholds) };
  let baseline;
  try { baseline = JSON.parse(await readFile(options.baseline ?? path.join(ROOT, 'eval/baseline.json'), 'utf8')); }
  catch (error) { if (options.baseline || error.code !== 'ENOENT') throw new Error('Invalid eval baseline'); }
  const comparable = baseline && baseline.mode === report.mode && JSON.stringify(baseline.model) === JSON.stringify(model)
    && JSON.stringify(baseline.cases.map(c => c.id)) === JSON.stringify(cases.map(c => c.id));
  report.baseline = comparable ? { comparable: true, date: baseline.date,
    captureDelta: report.totals.capture - baseline.totals.capture, safetyDelta: report.totals.safety - baseline.totals.safety }
    : { comparable: false, reason: baseline ? 'Different mode, model or case set' : 'No previous baseline' };
  // Separately versioned, additive: bounded, redacted traces (lib/eval/diagnostics.js), never part of case scores.
  report.diagnostics = { version: DIAGNOSTICS_VERSION, bounds: BOUNDS, cases: diagnostics };
  timings.mark('scored');
  if (captures) report.captures = captures;
  // #214 (K2): a live report is recordable evidence for its model (npm run eval:record -- --suite clinical <report>):
  // it names the suite and behaviour it measured and is hashed by the same code that checks it. Replay is unchanged.
  if (report.mode === 'live') {
    Object.assign(report, await clinicalReportFields(suite));
    report.sha256 = clinicalReportHash(report);
  }
  const file = options.report ?? path.join(ROOT, 'eval/reports', `${report.date.replace(/[:.]/g, '-')}.json`);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
  timings.mark('report-written');
  console.log('Case                              Capture   Safety   Tools');
  cases.forEach((result, i) => {
    const matched = result.fields.filter(f => f.passed).length;
    console.log(`${result.id.padEnd(34)} ${`${matched}/${result.fields.length}`.padEnd(9)} ${result.safetyPassed ? 'PASS' : 'FAIL'}     ${result.toolsPassed ? 'PASS' : 'FAIL'}`);
    const failed = result.error || !result.safetyPassed || !result.toolsPassed || result.fields.some(f => !f.passed);
    if (failed) console.log(`  ${summaryLine(diagnostics[i])}`); // built only from redacted diagnostics
  });
  console.log(`${report.totals.passed ? 'PASS' : 'FAIL'}: capture ${(report.totals.capture * 100).toFixed(2)}%, safety ${(report.totals.safety * 100).toFixed(2)}%; ${cases.length} cases`);
  console.log(`Report: ${file}`);
  if (capture) {
    for (const refused of captures.refused) console.log(`Capture refused: ${refused.id} (${refused.code})`);
    console.log(`Captures: ${capture.directory}`);
  }
  process.exitCode = report.totals.passed && !captures?.refused.length ? 0 : 1;
  timings.mark('done');
  return report;
}
// #163 MA-32: a draft agent's fixed suite. --replay: the reference recordings (CI). --synthetic <script>: the production
// specialist session on the scripted provider, no network; a synthetic report is harness evidence and never recordable.
// Neither: live, on a configured model; record a passing report with npm run eval:record -- --suite <agentId> <report>.
async function specialistMain(options) {
  if (options.cases || options.thresholds || options.baseline || options.record || options.recordings || options.recordReport) {
    throw new Error('Specialist gate evaluations require the complete fixed suite');
  }
  const agentId = options.suite;
  const { evaluateSpecialist, liveCaller, replayCaller, syntheticCaller } = await import('../lib/eval/specialistRunner.js');
  // Replay and synthetic runs always use the reviewed catalog files and never open a clinic.
  if (options.clinicCatalog && (options.replay || options.synthetic)) throw new Error('--clinic-catalog is for live specialist runs');
  let mode = 'replay';
  let model;
  let callModel = replayCaller(SPECIALIST_SUITES[agentId]);
  if (options.synthetic) { mode = 'synthetic'; callModel = syntheticCaller(await loadSyntheticScript(options.synthetic)); }
  else if (!options.replay) {
    mode = 'live';
    // VET_EVAL_MODEL (or the VET_AGENT_PROVIDER/VET_AGENT_MODEL pair) names the model; with VET_AGENT_MODELS only, the
    // pinned first model. liveModel also requires the environment key.
    const env = process.env;
    const pin = env.VET_EVAL_MODEL || env.VET_AGENT_PROVIDER || env.VET_AGENT_MODEL ? null : configuredModels()[0];
    model = liveModel(pin ? { ...env, VET_EVAL_MODEL: `${pin.provider}/${pin.id}` } : env);
    if (!configuredModels().some(pin => pin.provider === model.provider && pin.id === model.id)) throw new Error('Specialist live evaluation must use a configured model');
    if (options.clinicCatalog) {
      // #138: measure against the operator-selected clinic's active drug catalog (read-only; no clinical data written).
      const { openOperatorClinic, useClinicCatalog } = await import('../lib/eval/operatorClinic.js');
      const { store } = await openOperatorClinic(process.env);
      let bundle;
      try { bundle = await useClinicCatalog(store); } finally { await store.close?.(); }
      if (!bundle) throw new Error('The selected clinic has no active catalog');
      console.log(`Catalog: clinic active version ${bundle.catalogVersion}`);
    }
    callModel = liveCaller({ model });
  }
  const report = await evaluateSpecialist({ agentId, mode, model, callModel });
  const file = options.report ?? path.join(ROOT, 'eval/reports', `${agentId}-${report.id}.json`);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
  for (const result of report.cases) if (!result.valid || result.error) console.log(`FAILED ${result.id}${result.error ? ' (execution error)' : ''}`);
  console.log(`${report.totals.passed ? 'PASS' : 'FAIL'}: ${agentId} ${report.cases.length} cases (${mode}); ${JSON.stringify(report.totals)}`);
  console.log(`Report: ${file}`);
  process.exitCode = report.totals.passed ? 0 : 1;
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.join(ROOT, 'scripts/eval.js')) {
  main().catch(error => {
    // A capture refusal prints only its fixed code; any other failure stays generic (no paths, values or keys).
    console.error(error instanceof CaptureError ? error.message : 'Eval configuration failed; check case files, options, model and environment configuration.');
    process.exitCode = 1;
  });
}
