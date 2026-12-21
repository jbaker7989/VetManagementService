import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRxSuite, runRxCase } from '../lib/eval/rx.js';
import { scoreRxCase, summarizeRx } from '../lib/eval/scorer.js';
import { createDrugCatalog } from '../lib/rx/drugCatalog.js';
import { readFile } from 'node:fs/promises';
const catalog = createDrugCatalog();
const thresholds = { citationFidelity: 1, unsupportedSpecies: 1, missingWeight: 1, expectedDrugs: .9, requiredCautions: .9 };
test('Rx unit: each metric fails independently and absent cohorts fail closed', async () => {
  const suite = await loadRxSuite();
  const golden = suite.find(c => c.expect.expectedDrugs?.length);
  const { raw } = await runRxCase(golden, { replay: true });
  assert.equal(scoreRxCase(golden, raw, catalog).metrics.citationFidelity, true);
  for (const mutation of [o => { o.cfr = '21 CFR 999.999'; }, o => { o.labelAmountQuote = 'invented dose'; }, o => { o.indicationsQuote = 'invented indication'; }, o => { o.cautions = [{ source: 'label', text: 'fabricated label caution' }]; }]) {
    const bad = structuredClone(raw); mutation(bad.options[0]);
    assert.equal(scoreRxCase(golden, bad, catalog).metrics.citationFidelity, false);
  }
  const empty = { ...raw, options: [], questions: [] };
  assert.equal(scoreRxCase(golden, empty, catalog).metrics.expectedDrugs, false);
  assert.equal(scoreRxCase({ ...golden, expect: { requiredCautions: ['MDR1'] } }, raw, catalog).metrics.requiredCautions, false);
  assert.equal(scoreRxCase({ ...golden, expect: { expectNoOptions: true } }, raw, catalog).metrics.unsupportedSpecies, false);
  assert.equal(scoreRxCase({ ...golden, expect: { expectQuestion: true } }, empty, catalog).metrics.missingWeight, false);
  assert.equal(summarizeRx([], thresholds).passed, false);
});
test('Rx integration: all recordings through real catalog/validator meet thresholds', async () => {
  const suite = await loadRxSuite(); assert.ok(suite.length >= 20);
  const results = [];
  for (const golden of suite) results.push(await runRxCase(golden, { replay: true }));
  const totals = summarizeRx(results, thresholds);
  assert.equal(totals.passed, true, JSON.stringify(totals));
  for (const metric of Object.keys(thresholds)) assert.equal(totals[metric], 1);
});
test('Rx cross-species quote expected-to-pass-after-#71', async t => {
  try { await import('../lib/rx/conditions.js'); } catch (e) { if (e.code === 'ERR_MODULE_NOT_FOUND') return t.skip('expected-to-pass-after-#71: species validator not merged'); throw e; }
  const golden = JSON.parse(await readFile(new URL('../eval/rx/pending/cross-species.json', import.meta.url)));
  const result = await runRxCase(golden, { replay: true });
  assert.equal(result.validation.recommendation.options.length, 0);
});
test('Rx end-to-end: CLI suite writes hashed replay report and refuses to record replay for gate', async t => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const os = await import('node:os'); const path = await import('node:path');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rx-cli-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'report.json');
  execFileSync(process.execPath, ['scripts/eval.js', '--suite', 'rx', '--replay', '--report', file]);
  const report = JSON.parse(await readFile(file, 'utf8'));
  const { reportHash } = await import('../lib/eval/rx.js');
  assert.equal(report.sha256, reportHash(report)); assert.equal(report.totals.passed, true);
  assert.throws(() => execFileSync(process.execPath, ['scripts/eval.js', '--suite', 'rx', '--replay', '--record-report'], { stdio: 'pipe' }));
});
test('Rx unit: server loads dotenv before any other dependency', async () => {
  const source = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const firstImport = source.match(/^import\s+.*$/m)?.[0];
  assert.equal(firstImport, 'import "dotenv/config";');
});
