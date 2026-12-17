import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { loadSuite, runCase, ROOT, liveModel, selectCases } from '../lib/eval/runner.js';
import { summarize } from '../lib/eval/scorer.js';

export async function main(args = process.argv.slice(2)) {
  const options = { replay: false, record: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--replay') options.replay = true;
    else if (arg === '--record') options.record = true;
    else if (['--report', '--baseline', '--cases', '--thresholds'].includes(arg) && args[i + 1]) options[arg.slice(2)] = args[++i];
    else throw new Error('Unknown or incomplete eval option');
  }
  if (options.replay && options.record) throw new Error('--record requires live mode');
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
