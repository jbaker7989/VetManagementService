// Single definition of the patient and visit shapes. lib/tools.js (pi agent),
// agent-home/mcp/server.js (MCP) and the upload validation in lib/intake.js
// all import from here so the three entry points can't drift apart.
import { COST_TYPES, MAX_COST_LINES, costsError, costLineError, isWholeCents } from "./billing.js";

import { z } from "zod";
import { MAX_QUANTITY_DISPENSED, QUANTITY_UNITS, quantityPairProblem } from "./controlledSubstances.js";
import { hasNonLatinLetter, normalizeMedicationName } from "./rx/dea.js";

const ownerFields = {
  name: z.string().max(200).optional(),
  phone: z.string().max(50).optional(),
  email: z.string().max(254).optional(),
  address: z.string().max(500).optional(),
};

// Server-owned metadata is deliberately absent from patientFields: the model cannot send it.
export const PATIENT_SERVER_SET_FIELDS = Object.freeze(["weightRecordedAt"]);
export function withoutPatientServerFields(fields) {
  return Object.fromEntries(Object.entries(fields).filter(([key]) => !PATIENT_SERVER_SET_FIELDS.includes(key)));
}

export const patientFields = {
  id: z.string().max(50).describe("Existing patient id to update; omit to create new").optional(),
  name: z.string().max(200).optional(),
  species: z.string().max(100).optional(),
  breed: z.string().max(200).optional(),
  allergies: z.string().max(1000).describe("Known drug or other allergies and the reaction seen, or 'none known' when staff say so").optional(),
  currentMedications: z.string().max(2000).optional(),
  supplements: z.string().max(2000).optional(),
  pregnancyLactation: z.string().max(500).optional(),
  environment: z.string().max(1000).optional(),
  // Clinical correction note only; weightRecordedAt remains trusted server metadata.
  weightDateCorrection: z.string().max(100).optional(),
  sex: z.enum(["male", "female", "unknown"]).optional(),
  neutered: z.boolean().optional(),
  dateOfBirth: z.string().max(40).nullable().optional(),
  approximateAge: z.string().max(100).nullable().optional(),
  weightKg: z.number().nullable().optional(),
  distinguishingCharacteristics: z.string().max(1000).nullable().optional(),
  owner: z.object(ownerFields).optional(),
  isActive: z.boolean().describe("Set false if the pet has died").optional(),
  deathDate: z.string().max(40).nullable().optional(),
};

// Upload rows are stricter than the tool schema: unknown columns are rejected
// and a new patient needs the fields the store requires to create one.
export const PatientRecord = z
  .object(patientFields)
  .strict()
  .refine((p) => p.id || (p.name && p.species), { message: "name and species are required when id is not given" });

const TreatmentLogEntry = z.object({
  timestamp: z.string().max(40).optional(),
  performedBy: z.string().max(200),
  note: z.string().max(2000),
});

const MedicationEntry = z.object({
  name: z
    .string()
    .max(200)
    .refine((name) => normalizeMedicationName(name).length > 0, "medication name is empty")
    .refine((name) => !hasNonLatinLetter(name), "medication name must use Latin letters"),
  dosage: z.string().max(100),
  frequency: z.string().max(100),
  quantity: z.string().max(100).optional(),
  route: z.string().max(100),
  instructions: z.string().max(1000),
  administeredAt: z.string().max(40).nullable().optional(),
  // FDA prescription record (lib/prescriptions.js). The server adds ownerName, prescribedAt and location itself.
  prescribedBy: z
    .string()
    .max(200)
    .describe("Prescribing veterinarian's name exactly as on the clinic roster; defaults to the visit's assigned veterinarian")
    .optional(),
  fdaReference: z
    .string()
    .max(100)
    .describe("FDA approval citation the dose came from, e.g. '21 CFR 520.304', when the Rx recommendation agent supplied it")
    .optional(),
  // DEA records (#51, K1): required for a controlled (scheduled) drug. The server adds deaSchedule and deaRegistration.
  quantityDispensed: z
    .number()
    .positive()
    .max(MAX_QUANTITY_DISPENSED)
    .describe("Total quantity dispensed; required for a controlled (DEA-scheduled) drug")
    .optional(),
  quantityUnits: z.enum(QUANTITY_UNITS).describe("Units of quantityDispensed; required with it").optional(),
  // Extra-label (AMDUCA) record, MA-10 (lib/extraLabel.js). The store enforces every rule; always prescriber-signed.
  extraLabel: z
    .literal(true)
    .describe("true only when the veterinarian explicitly records extra-label (off-label, AMDUCA) use; omit otherwise")
    .optional(),
  extraLabelJustification: z
    .string()
    .max(1000)
    .describe("Required with extraLabel: the veterinarian's justification, 20 to 1000 characters")
    .optional(),
  extraLabelDeparture: z
    .array(z.enum(["species", "dose", "indication", "route"]))
    .min(1)
    .max(4)
    .describe("Required with extraLabel: which labeled use this departs from (species, dose, indication, route)")
    .optional(),
  withdrawalTime: z
    .string()
    .max(200)
    .describe("Extra-label only: the extended withdrawal time; required for food-animal species")
    .optional(),
});

const CostEntry = z.object({
  item: z.string().max(200),
  amount: z.number().refine(isWholeCents, "amount must be in whole cents (at most 2 decimal places)"),
  reason: z.string().max(200).describe("Required reason for a discount").optional(),
  type: z
    .enum(COST_TYPES)
    .describe(
      "Use discount for negative adjustments with a reason. Charges must be nonnegative. Mark the veterinarian's professional fee as 'vet-fee'. Do NOT add an " +
        "'office-charge' line yourself; the server computes it from the vet fee.",
    ),
}).superRefine((entry, ctx) => {
  const problem = costLineError(entry);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});

const MAX_ENTRIES = 50;

export const visitFields = {
  id: z.string().max(50).describe("Existing visit id to update; omit to create new").optional(),
  patientId: z.string().max(50).optional(),
  intakeType: z.enum(["scheduled", "walk-in"]).optional(),
  scheduledAt: z.string().max(40).nullable().optional(),
  checkedInAt: z.string().max(40).optional(),
  assignedVeterinarian: z.string().max(200).nullable().optional(),
  reasonForVisit: z.string().max(1000).optional(),
  diagnosis: z.string().max(1000).nullable().optional(),
  status: z.enum(["checked-in", "in-treatment", "awaiting-followup", "closed"]).optional(),
  treatmentLog: z.array(TreatmentLogEntry).max(MAX_ENTRIES).optional(),
  // K1 (#51): quantityDispensed and quantityUnits are given together or not at all, on every entry.
  medications: z
    .array(MedicationEntry)
    .max(MAX_ENTRIES)
    .superRefine((entries, ctx) => entries.forEach((entry, index) => {
      if (quantityPairProblem(entry)) ctx.addIssue({ code: "custom", path: [index, "quantityUnits"], message: "quantityDispensed and quantityUnits must be given together" });
    }))
    .optional(),
  // +1 leaves room for the server's office-charge line when a saved bill is resent unchanged.
  costs: z
    .array(CostEntry)
    .max(MAX_COST_LINES + 1)
    .superRefine((costs, ctx) => {
      const problem = costsError(costs);
      if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
    })
    .optional(),
  followUp: z
    .object({
      scheduled: z.boolean().optional(),
      date: z.string().max(40).nullable().optional(),
      reason: z.string().max(1000).nullable().optional(),
    })
    .optional(),
};
