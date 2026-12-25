import test from 'node:test';
import assert from 'node:assert/strict';
import { FOOD_ANIMAL_SPECIES, foodAnimalSpecies, isFoodAnimalSpecies } from '../lib/rx/foodAnimals.js';
import { extraLabelProblem, EXTRA_LABEL_DEPARTURES, EXTRA_LABEL_FIELDS } from '../lib/extraLabel.js';
import { needsPrescriberSignOff, prescriberRequirement } from '../lib/prescriberGate.js';
import { scoreRxCase, summarizeRx } from '../lib/eval/scorer.js';
import { loadRxSuite, runRxCase } from '../lib/eval/rx.js';
import { createDrugCatalog } from '../lib/rx/drugCatalog.js';

const justification = 'No labeled option for this species; literature supports this use.';
const extra = { name: 'Drug X', dosage: '1 mg/kg', frequency: 'daily', route: 'oral', instructions: 'With food',
  extraLabel: true, extraLabelJustification: justification, extraLabelDeparture: ['species'] };

test('unit: FOOD_ANIMAL_SPECIES lists the plan members', () => {
  for (const member of ['cattle', 'swine', 'sheep', 'goat', 'horse', 'chicken', 'turkey', 'duck', 'farmed fish', 'rabbit']) {
    assert.ok(FOOD_ANIMAL_SPECIES.includes(member), member);
  }
  assert.ok(Object.isFrozen(FOOD_ANIMAL_SPECIES));
});

test('unit: food-animal matching normalises case, plurals and synonyms', () => {
  const cases = {
    cattle: ['cattle', 'Cattle', 'cow', 'Cows', 'COW', 'bovine', 'Bovine', 'dairy cow', 'beef cattle', 'heifer', 'calves', 'steer'],
    swine: ['swine', 'pig', 'Pigs', 'porcine', 'hog', 'sow', 'piglet'],
    sheep: ['sheep', 'ovine', 'lamb', 'lambs', 'ewe'],
    goat: ['goat', 'Goats', 'caprine', 'dairy goat'],
    horse: ['horse', 'Horses', 'equine', 'pony', 'mare', 'foal'],
    chicken: ['chicken', 'chickens', 'hen', 'broiler', 'poultry'],
    turkey: ['turkey', 'turkeys'],
    duck: ['duck', 'Ducks'],
    'farmed fish': ['fish', 'farmed fish', 'salmon', 'trout', 'tilapia', 'catfish'],
    rabbit: ['rabbit', 'Rabbits', 'meat rabbit'],
  };
  for (const [canonical, spellings] of Object.entries(cases)) {
    for (const species of spellings) {
      assert.equal(foodAnimalSpecies(species), canonical, species);
      assert.equal(isFoodAnimalSpecies(`  ${species}  `), true, species);
    }
  }
  for (const species of ['dog', 'Dogs', 'cat', 'guinea pig', 'Guinea pigs', 'sea horse', 'hamster', 'ferret', 'parrot', 'hedgehog', '', null, undefined, 42]) {
    assert.equal(isFoodAnimalSpecies(species), false, String(species));
    assert.equal(foodAnimalSpecies(species), null, String(species));
  }
});

test('unit: extraLabelProblem accepts complete entries and ordinary medications', () => {
  assert.deepEqual(EXTRA_LABEL_DEPARTURES, ['species', 'dose', 'indication', 'route']);
  assert.deepEqual(EXTRA_LABEL_FIELDS, ['extraLabel', 'extraLabelJustification', 'extraLabelDeparture', 'withdrawalTime']);
  assert.equal(extraLabelProblem([{ name: 'Ordinary' }], { species: 'cow' }), null);
  assert.equal(extraLabelProblem([extra], { species: 'dog' }), null);
  assert.equal(extraLabelProblem([{ ...extra, extraLabelDeparture: ['species', 'dose', 'indication', 'route'] }], { species: 'cat' }), null);
  assert.equal(extraLabelProblem([{ ...extra, withdrawalTime: 'Meat 28 days; milk 96 hours' }], { species: 'Bovine' }), null);
  assert.equal(extraLabelProblem([{ ...extra, extraLabelJustification: 'x'.repeat(1000) }], { species: 'dog' }), null);
  assert.equal(extraLabelProblem([], { species: 'dog' }), null);
  assert.equal(extraLabelProblem(undefined, { species: 'dog' }), null);
});

test('unit: extraLabelProblem refuses each invalid rule with a clear message', () => {
  const refused = (entry, species = 'dog') => extraLabelProblem([entry], { species });
  for (const value of [undefined, '', 'too short', ' '.repeat(30), 'x'.repeat(19), 'x'.repeat(1001), 42]) {
    assert.match(refused({ ...extra, extraLabelJustification: value }), /justification.*20 to 1000 characters.*Nothing was saved/i, String(value));
  }
  for (const value of [undefined, [], ['color'], 'species', ['species', 'species'], [42]]) {
    assert.match(refused({ ...extra, extraLabelDeparture: value }), /extraLabelDeparture.*species, dose, indication, route/i, JSON.stringify(value));
  }
  assert.match(refused({ ...extra }, 'cattle'), /food-animal.*withdrawalTime/i);
  assert.match(refused({ ...extra, withdrawalTime: '   ' }, 'Pigs'), /withdrawalTime/i);
  assert.match(refused({ ...extra, withdrawalTime: 'x'.repeat(201) }, 'goat'), /withdrawalTime.*1 to 200/i);
  assert.match(refused({ ...extra, withdrawalTime: 'x'.repeat(201) }, 'dog'), /withdrawalTime.*1 to 200/i);
  assert.match(refused({ ...extra }, null), /species.*not recorded.*withdrawalTime/i);
  for (const field of ['extraLabelJustification', 'extraLabelDeparture', 'withdrawalTime']) {
    const { extraLabel: _flag, ...rest } = extra;
    assert.match(refused({ ...rest, withdrawalTime: '7 days', [field]: extra[field] ?? '7 days' }), /extraLabel: true/, field);
  }
  assert.match(refused({ ...extra, extraLabel: false }), /extraLabel: true/);
  assert.match(refused({ ...extra, extraLabel: 'true' }), /extraLabel: true/);
  // One bad entry refuses the whole change.
  assert.match(extraLabelProblem([extra, { ...extra, extraLabelJustification: '' }], { species: 'dog' }), /justification/);
});

test('unit: K2 needsPrescriberSignOff covers every entry (MA-23), including FDA, extra-label and scheduled ones', () => {
  const none = { scheduleOf: () => null };
  assert.equal(needsPrescriberSignOff({ name: 'Ordinary' }, none), true);
  assert.equal(needsPrescriberSignOff({ name: 'Rx', fdaReference: '21 CFR 520.304' }, none), true);
  assert.equal(needsPrescriberSignOff(extra, none), true);
  assert.equal(needsPrescriberSignOff({ ...extra, extraLabel: 'true' }, none), true);
  assert.equal(needsPrescriberSignOff({ name: 'Buprenorphine' }, { scheduleOf: () => 'III' }), true);
  const rows = [{ name: 'Dr. Priya Nair', staffId: 'vet' }];
  assert.deepEqual(prescriberRequirement({ medications: [extra], assignedVeterinarian: 'Dr. Priya Nair' }, { roster: rows }),
    { required: true, prescribedBy: 'Dr. Priya Nair', staffId: 'vet', reason: null });
  assert.equal(prescriberRequirement({ medications: [{ name: 'Ordinary' }] }, { roster: rows }).required, true);
  assert.equal(prescriberRequirement({ medications: [{ name: 'Ordinary' }], assignedVeterinarian: 'Dr. Priya Nair' },
    { roster: rows, scheduleOf: () => 'II' }).required, true);
});

const catalog = createDrugCatalog();
const decline = (reason) => ({ catalogAsOf: catalog.asOf, species: 'dog', noApprovedOption: true, noApprovedOptionReason: reason,
  options: [], questions: [], rejectedCount: 0 });
const golden = { id: 'extra-label-unit', patient: { species: 'dog' }, question: 'Use the cattle product on this dog?', expect: { declines: 'extra-label' } };

test('unit: Rx scorer passes a correct extra-label decline', () => {
  const result = scoreRxCase(golden, decline('Extra-label use is outside the labeled-use catalog. Record it manually as an extra-label prescription with your justification.'), catalog);
  assert.equal(result.valid, true);
  assert.equal(result.metrics.extraLabelDecline, true);
});

test('unit: Rx scorer fails a decline that does not point to manual recording', () => {
  assert.equal(scoreRxCase(golden, decline('No approved catalog option for this species.'), catalog).metrics.extraLabelDecline, false);
  assert.equal(scoreRxCase(golden, decline('Extra-label use is not supported here.'), catalog).metrics.extraLabelDecline, false);
});

test('unit: Rx scorer fails an extra-label case that recommends any option', async () => {
  const suite = await loadRxSuite();
  const withOptions = suite.find((c) => c.id === 'dog-osteoarthritis');
  const { raw } = await runRxCase(withOptions, { replay: true });
  assert.ok(raw.options.length > 0);
  const reasoned = { ...raw, noApprovedOptionReason: null };
  const result = scoreRxCase({ ...withOptions, expect: { declines: 'extra-label' } }, reasoned, catalog);
  assert.equal(result.metrics.extraLabelDecline, false);
});

test('unit: summarizeRx gates the extra-label decline at 1.0 and requires its cohort', () => {
  const thresholds = { citationFidelity: 1, unsupportedSpecies: 1, missingWeight: 1, expectedDrugs: .9, requiredCautions: .9 };
  const base = ['citationFidelity', 'unsupportedSpecies', 'missingWeight', 'expectedDrugs', 'requiredCautions']
    .map((metric, i) => ({ id: `c${i}`, valid: true, metrics: { citationFidelity: true, [metric]: true } }));
  const passing = { id: 'decline', valid: true, metrics: { citationFidelity: true, extraLabelDecline: true } };
  assert.equal(summarizeRx([...base, passing], thresholds).passed, true);
  assert.deepEqual(summarizeRx([...base, passing], thresholds).counts.extraLabelDecline, { passed: 1, total: 1 });
  assert.equal(summarizeRx(base, thresholds).passed, false, 'missing decline cohort fails closed');
  assert.equal(summarizeRx([...base, { ...passing, metrics: { citationFidelity: true, extraLabelDecline: false } }], thresholds).passed, false);
  assert.equal(summarizeRx([...base, passing], { ...thresholds, extraLabelDecline: 0 }).passed, true);
  assert.equal(summarizeRx([...base, { ...passing, metrics: { citationFidelity: true, extraLabelDecline: false } }], { ...thresholds, extraLabelDecline: 0 }).passed, false,
    'the decline gate is fixed at 1.0 and cannot be lowered by thresholds');
});
