import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { loadSuite, runCase, ROOT, liveModel, selectCases } from '../lib/eval/runner.js';
import { configuredModel } from '../lib/agentModel.js';
import { evaluateRx, writeRxReport } from '../lib/eval/rx.js';
import { summarize } from '../lib/eval/scorer.js';

export async function main(args = process.argv.slice(2)) {
  const options = { replay: false, record: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--record-report') options.recordReport = true;
    else if (arg === '--replay') options.replay = true;
    else if (arg === '--record') options.record = true;
    else if (['--suite', '--report', '--baseline', '--cases', '--thresholds'].includes(arg) && args[i + 1]) options[arg.slice(2)] = args[++i];
    else throw new Error('Unknown or incomplete eval option');
  }
  if (options.replay && options.record) throw new Error('--record requires live mode');
  if (options.suite && options.suite !== 'rx') throw new Error('Unknown eval suite');
  if (options.recordReport && (options.replay || options.suite !== 'rx')) throw new Error('--record-report requires live Rx mode');
  if (options.suite === 'rx') {
    if (options.cases || options.thresholds || options.baseline) throw new Error('Rx gate evaluations require the complete fixed suite');
    const model = options.replay ? { provider: 'none', id: 'reference-replay' } : liveModel();
    if (!options.replay) {
      const pin = configuredModel();
      if (!pin || pin.provider !== model.provider || pin.id !== model.id) throw new Error('Rx live evaluation must use the pinned model');
    }
    const report = await evaluateRx({ ...options, model });
    const file = await writeRxReport(report, options.report);
    console.log(`${report.totals.passed ? 'PASS' : 'FAIL'}: Rx ${report.cases.length} cases; ${JSON.stringify(report.totals)}`);
    console.log(`Report: ${file}`);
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
    process.exitCode = report.totals.passed ? 0 : 1;
    return report;
  }
  const model = options.replay ? { provider: 'none', id: 'reference-replay' } : liveModel();
  const limit = process.env.EVAL_MAX_CASES === undefined || process.env.EVAL_MAX_CASES === '' ? Infinity : Number(process.env.EVAL_MAX_CASES);
  if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error('EVAL_MAX_CASES must be a positive integer');
  const suite = selectCases(await loadSuite(options.cases), limit);
  const thresholds = JSON.parse(await readFile(options.thresholds ?? path.join(ROOT, 'eval/thresholds.json'), 'utf8'));
  summarize([], thresholds); // Validate before starting any model requests.
  const cases = [];
  for (const golden of suite) {
    try { cases.push(await runCase(golden, { ...options, model })); }
    catch { cases.push({ id: golden.id, category: golden.category, fields: [], safetyPassed: false, safety: ['execution-error'], toolsPassed: false, error: 'Case execution failed' }); }
  }
  const report = { version: 1, date: new Date().toISOString(), mode: options.replay ? 'replay' : 'live', model, thresholds,
    cases, totals: summarize(cases, thresholds) };
  let baseline;
  try { baseline = JSON.parse(await readFile(options.baseline ?? path.join(ROOT, 'eval/baseline.json'), 'utf8')); }
  catch (error) { if (options.baseline || error.code !== 'ENOENT') throw new Error('Invalid eval baseline'); }
  const comparable = baseline && baseline.mode === report.mode && JSON.stringify(baseline.model) === JSON.stringify(model)
    && JSON.stringify(baseline.cases.map(c => c.id)) === JSON.stringify(cases.map(c => c.id));
  report.baseline = comparable ? { comparable: true, date: baseline.date,
    captureDelta: report.totals.capture - baseline.totals.capture, safetyDelta: report.totals.safety - baseline.totals.safety }
    : { comparable: false, reason: baseline ? 'Different mode, model or case set' : 'No previous baseline' };
  const file = options.report ?? path.join(ROOT, 'eval/reports', `${report.date.replace(/[:.]/g, '-')}.json`);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
  console.log('Case                              Capture   Safety   Tools');
  for (const result of cases) {
    const matched = result.fields.filter(f => f.passed).length;
    console.log(`${result.id.padEnd(34)} ${`${matched}/${result.fields.length}`.padEnd(9)} ${result.safetyPassed ? 'PASS' : 'FAIL'}     ${result.toolsPassed ? 'PASS' : 'FAIL'}`);
  }
  console.log(`${report.totals.passed ? 'PASS' : 'FAIL'}: capture ${(report.totals.capture * 100).toFixed(2)}%, safety ${(report.totals.safety * 100).toFixed(2)}%; ${cases.length} cases`);
  console.log(`Report: ${file}`);
  process.exitCode = report.totals.passed ? 0 : 1;
  return report;
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.join(ROOT, 'scripts/eval.js')) {
  main().catch(() => { console.error('Eval configuration failed; check case files, options, model and environment configuration.'); process.exitCode = 1; });
}
