import { z } from 'zod';
import { patientFields, visitFields } from '../schema.js';
import { calculateDose, suggestTablets } from './dose.js';
import { scheduleFor } from './dea.js';
import { currentMedications } from '../prescriptionHistory.js';

export const tabletSuggestionReasonSchema = z.enum([
  'outside-tolerance', 'below-smallest-strength', 'no-strengths', 'labeled-maximum',
]);

export const clinicalFields = ['species', 'breed', 'weightKg', 'allergies', 'currentMedications', 'supplements', 'pregnancyLactation', 'environment', 'weightDateCorrection'];
const corrections = z.object(Object.fromEntries(clinicalFields.map((key) => [key, patientFields[key]]))).strict()
  .extend({ weightKg: z.number().positive().nullable().optional() })
  .refine((value) => Object.keys(value).length > 0, 'At least one correction is required');
const required = (limit) => z.string().trim().min(1).max(limit);
const prescription = visitFields.medications.unwrap().element.extend({
  name: required(200), fdaReference: required(100), route: required(100), dosage: required(100),
  frequency: required(100), quantity: required(100), instructions: required(1000),
}).strict();
export const rxProposalSchema = z.discriminatedUnion('kind', [
  z.object({ sessionId: required(128), kind: z.literal('patient'), fields: corrections }).strict(),
  z.object({ sessionId: required(128), kind: z.literal('medication'), medication: prescription }).strict(),
]);

export function clinicalContext(patient, visit) {
  return {
    species: patient.species ?? '', breed: patient.breed ?? '', weightKg: patient.weightKg ?? null,
    weightRecordedAt: patient.weightRecordedAt ?? '', weightDateCorrection: patient.weightDateCorrection ?? '',
    allergies: patient.allergies ?? '',
    // #196: voided and superseded entries are history, not what the patient is on.
    currentMedications: patient.currentMedications ?? currentMedications(visit).map((m) => [m.name, m.dosage, m.frequency].filter(Boolean).join(' ')).join('\n'),
    supplements: patient.supplements ?? '', pregnancyLactation: patient.pregnancyLactation ?? '', environment: patient.environment ?? '',
  };
}

export function attachDoses(recommendation, { catalog, patient, now = Date.now() }) {
  if (!recommendation) return null;
  return { ...recommendation, options: recommendation.options.map((option) => {
    let deaSchedule = null;
    // A calculator failure on one option must never discard a verified answer: show "calculate manually".
    try {
      const section = catalog.get(option.cfr);
      deaSchedule = scheduleFor(section);
      const dose = calculateDose({ section, labelAmountQuote: option.labelAmountQuote, patient, now });
      const tabletSuggestions = dose.kind === 'calculated' ? dose.phases.map((phase) => {
        const suggestion = suggestTablets({
          section, targetMg: phase.minMg, minMg: phase.minMg, maxMg: phase.maxMg, isRange: phase.isRange,
        });
        return suggestion.reason ? { reason: tabletSuggestionReasonSchema.parse(suggestion.reason) } : suggestion;
      }) : [];
      return { ...option, deaSchedule, dose, tabletSuggestions };
    } catch {
      return { ...option, deaSchedule, dose: { kind: 'unparseable', reason: 'calculation-error' }, tabletSuggestions: [] };
    }
  }) };
}
