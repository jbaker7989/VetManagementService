import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestTablets } from '../lib/rx/dose.js';
import { attachDoses } from '../lib/rx/uiContracts.js';

const section = (strengths, wording) => ({ text: `(a) Specifications. Each tablet contains ${strengths} mg drug.\n(b) Sponsor. Synthetic.\n(c) Amount. ${wording}` });
const suggest = (strengths, wording, targetMg, bounds = {}) => suggestTablets({ section: section(strengths, wording), targetMg, ...bounds });

test('unit review #75: per-weight up-to ranges do not become total maximums', () => {
  for (const unit of ['/kg', '/lb', ' per kg', ' per pound', '/kilogram', ' per pounds']) {
    for (const prefix of ['Up to', 'Not to exceed', 'Maximum dose of']) {
      assert.equal(suggest(10, `Give 2 to 4 mg${unit}. ${prefix} 4 mg${unit}.`, 20, { minMg: 20, maxMg: 40 }).deliveredMg, 20, `${prefix} ${unit}`);
    }
  }
  assert.equal(suggest(100, 'For up to 14 days, give a 100 mg tablet.', 100).deliveredMg, 100);
});

test('unit review #75: a total maximum caps selection without refusing permitted candidates', () => {
  for (const wording of ['Not to exceed 100 mg.', 'Maximum dose of 100 mg.', 'Up to 100 mg.']) {
    assert.equal(suggest('95, 105', wording, 100).deliveredMg, 95, wording);
    assert.equal(suggest(100, wording, 100).deliveredMg, 100, wording);
    assert.deepEqual(suggest(120, wording, 120), { reason: 'labeled-maximum' }, wording);
  }
  // The closest count can exceed the cap while a smaller count still fits tolerance.
  assert.equal(suggest(1, 'Not to exceed 92 mg.', 100).deliveredMg, 92);
  assert.equal(suggest(100, 'Not to exceed 100 mg.', 105).deliveredMg, 100);
  assert.equal(suggest('95, 95.01', 'Not to exceed 95 mg.', 95.01).deliveredMg, 95);
  assert.equal(suggest('90, 100', 'Not to exceed 100 mg. Maximum total dose is 90 mg.', 100).deliveredMg, 90);
});

test('unit review #75: unknown total maximums fail closed and unrelated refusals stay precise', () => {
  assert.deepEqual(suggest(10, 'Not to exceed the individually prescribed mg.', 10), { reason: 'labeled-maximum' });
  assert.deepEqual(suggest(57, 'Not to exceed 200 mg.', 150), { reason: 'outside-tolerance' });
  assert.deepEqual(suggest(10, 'Maximum dose of 100 mg.', 1), { reason: 'below-smallest-strength' });
});

test('integration review #75: UI attachment retains per-weight ranges and enforces total caps', () => {
  const quote = '2 to 4 mg/kg once daily.';
  const now = '2026-12-20T00:00:00Z';
  const attach = (weightKg, wording) => attachDoses({ options: [{ cfr: 'synthetic', labelAmountQuote: quote }] }, {
    catalog: { get: () => section(40, `${quote} ${wording}`) }, patient: { species: 'dog', weightKg, weightRecordedAt: now }, now,
  }).options[0];
  assert.equal(attach(30, 'Up to 4 mg/kg.').tabletSuggestions[0].deliveredMg, 80);
  assert.equal(attach(30, 'Not to exceed 100 mg.').tabletSuggestions[0].deliveredMg, 80);
  assert.deepEqual(attach(60, 'Not to exceed 100 mg.').tabletSuggestions, [{ reason: 'labeled-maximum' }]);
});
