import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { suggestTablets } from '../lib/rx/dose.js';
import { attachDoses } from '../lib/rx/uiContracts.js';
import { createDrugCatalog } from '../lib/rx/drugCatalog.js';
const section = (strength, scored = '') => ({ text: `(a) Specifications. Each ${scored}tablet contains ${strength} mg drug.\n(b) Sponsor.` });
const suggest = (strength, targetMg, scored = '') => suggestTablets({ section: section(strength, scored), targetMg, minMg: targetMg, maxMg: targetMg });

test('unit #75: single-value nearest candidate accepts over and under and scored halves', () => {
  assert.equal(suggest(11, 10)?.deliveredMg, 11);
  assert.equal(suggest(9, 10)?.deliveredMg, 9);
  assert.equal(suggest(10, 14, 'scored ')?.count, 1.5);
  assert.equal(suggest('9, 10.5', 10)?.deliveredMg, 10.5);
  assert.equal(suggest('3, 11', 10)?.deliveredMg, 11); // nearest ties prefer fewer tablets
});
test('unit #75: exact rational tolerance boundaries and closed refusal reasons', () => {
  assert.equal(suggest(11, 10)?.differencePct, 10);
  assert.equal(suggest('8, 11.001', 10)?.reason, 'outside-tolerance');
  assert.equal(suggest(8.999, 10)?.reason, 'outside-tolerance');
  assert.equal(suggest(10, 1)?.reason, 'below-smallest-strength');
  assert.equal(suggestTablets({ section: { text: '' }, targetMg: 10, maxMg: 10 })?.reason, 'no-strengths');
});
test('unit #75: ranges stay bounded and explicit labelled maxima never authorize excess', () => {
  assert.equal(suggestTablets({ section: section(11), targetMg: 10, minMg: 10, maxMg: 10.5 })?.reason, 'below-smallest-strength');
  const catalog = { get: () => ({ text: section(11).text + ' 1 mg/kg once daily, not to exceed 10 mg.' }) };
  const out = attachDoses({ options: [{ cfr: 'synthetic', labelAmountQuote: '1 mg/kg once daily, not to exceed 10 mg.' }] }, { catalog, patient: { species: 'dog', weightKg: 10, weightRecordedAt: '2026-12-20T00:00:00Z' }, now: '2026-12-20T00:00:00Z' });
  assert.deepEqual(out.options[0].tabletSuggestions, []);
  assert.equal(out.options[0].dose.reason, 'dose-cap-or-titration');
});
test('unit #75: tolerance defaults to 10 and invalid configuration fails module load', () => {
  for (const [raw, expected] of [['', 10], ['10', 10], ['25', 25], ['0.5', .5], ['0', null], ['25.01', null], ['-1', null], ['NaN', null], ['Infinity', null], [' ', null]]) {
    const proc = spawnSync(process.execPath, ['--input-type=module', '-e', "import { RX_TABLET_TOLERANCE_PCT as t } from './lib/rx/dose.js'; console.log(t)"], { env: { ...process.env, RX_TABLET_TOLERANCE_PCT: raw }, encoding: 'utf8' });
    if (expected === null) { assert.notEqual(proc.status, 0); assert.match(proc.stderr, /RX_TABLET_TOLERANCE_PCT/); }
    else { assert.equal(proc.status, 0, proc.stderr); assert.equal(Number(proc.stdout), expected); }
  }
  const proc = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { suggestTablets } from './lib/rx/dose.js';
    console.log(JSON.stringify(suggestTablets({section:{text:'(a) Specifications. Each tablet contains 12 mg drug.\\n(b) Sponsor.'},targetMg:10,maxMg:10})));
  `], { env: { ...process.env, RX_TABLET_TOLERANCE_PCT: '25' }, encoding: 'utf8' });
  assert.equal(proc.status, 0, proc.stderr);
  assert.equal(JSON.parse(proc.stdout).deliveredMg, 12);
});
test('integration #75: four real catalog issue probes use deterministic UI attachment', () => {
  const catalog = createDrugCatalog();
  const now = '2026-12-20T00:00:00Z';
  for (const [cfr, weightKg, labelAmountQuote, expected] of [
    ['520.304', 30, '2 mg per pound (/lb) of body weight once daily or 1 mg/lb twice daily.', 125],
    ['520.928', 30, '5 mg/kg', null],
    ['520.928', 11.4, '5 mg/kg', 57],
    ['520.1084', 20, '2 mg/kg', 40],
  ]) {
    const out = attachDoses({ options: [{ cfr: `21 CFR ${cfr}`, labelAmountQuote }] }, { catalog, patient: { species: 'dog', weightKg, weightRecordedAt: now }, now });
    const option = out.options[0];
    assert.equal(option.dose.kind, 'calculated', JSON.stringify(option));
    if (expected === null) assert.equal(option.tabletSuggestions[0].reason, 'outside-tolerance');
    else assert.equal(option.tabletSuggestions[0].deliveredMg, expected);
  }
});

test('integration #75: a narrow range rounded to one dose never gains single-label tolerance', () => {
  const quote = '1 to 1.001 mg/kg once daily.';
  const catalog = { get: () => ({ text: section(9.5).text + quote }) };
  const out = attachDoses({ options: [{ cfr: 'synthetic', labelAmountQuote: quote }] }, { catalog, patient: { species: 'dog', weightKg: 10, weightRecordedAt: '2026-12-20T00:00:00Z' }, now: '2026-12-20T00:00:00Z' });
  assert.equal(out.options[0].tabletSuggestions[0].reason, 'outside-tolerance');
});
