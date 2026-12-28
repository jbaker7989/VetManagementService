// Each context lists its code-owned instructions, prompt fields and tool payloads.
// A true leaf permits a scalar. An array with one entry describes each element.
const fields = (names) => Object.fromEntries(names.split(" ").map((name) => [name, true]));

const patient = fields("id name species breed sex neutered dateOfBirth approximateAge weightKg weightRecordedAt weightDateCorrection allergies currentMedications supplements pregnancyLactation environment distinguishingCharacteristics isActive deathDate createdAt updatedAt");
const clinicPatient = { ...patient, owner: fields("name") };
const patientUpdate = { ...fields("id name species breed allergies currentMedications supplements pregnancyLactation environment weightDateCorrection sex neutered dateOfBirth approximateAge weightKg distinguishingCharacteristics isActive deathDate"), owner: fields("name phone email address") };
const patientCandidate = fields("id species breed ownerFirstName");
const rxPatientCandidate = fields("id species breed");

const treatment = fields("timestamp note performedBy");
const rxMedication = fields("name dosage frequency quantity route instructions administeredAt prescribedAt fdaReference extraLabel withdrawalTime status");
const medication = {
  ...fields("name dosage frequency quantity route instructions administeredAt prescribedBy fdaReference quantityDispensed quantityUnits extraLabel extraLabelJustification withdrawalTime"),
  extraLabelDeparture: [true],
};
const costs = fields("item amount reason type");
const followUp = fields("scheduled date reason");
const visitUpdate = {
  ...fields("id patientId intakeType scheduledAt checkedInAt assignedVeterinarian reasonForVisit diagnosis status"),
  treatmentLog: [treatment], medications: [medication], costs: [costs], followUp,
};
const clinicVisit = {
  ...visitUpdate,
  ...fields("totalCost createdAt updatedAt note"), // legacy visit note accepted by the JSON importer
  medications: [{ ...medication, ...fields("ownerName prescribedAt location deaSchedule") }],
  prescriptionCorrections: [fields("id kind index name prescribedAt replacementIndex reason prescribedBy correctedAt")],
  visitSummary: { ...fields("reason findings treatment whenToCall"), medications: [true] },
  ownerReminder: fields("message forDate"),
  triage: fields("level specialty reasons decidedBy"),
};
const rxVisit = {
  ...fields("id patientId status checkedInAt reasonForVisit diagnosis"),
  treatmentLog: [fields("timestamp note")], medications: [rxMedication],
};

const fdaDrug = {
  ...fields("cfr deaSchedule name part prescriptionOnly route status text"),
  activeIngredients: [true], applications: [true], ingredients: [true], sources: [true], species: [true],
  withdrawnApplications: [true], withdrawal: fields("date citation url"),
  notices: [fields("id kind date citation url summary")],
};

const proposals = {
  upsert_patient: { arguments: patientUpdate, result: clinicPatient },
  upsert_visit: { arguments: visitUpdate, result: clinicVisit },
};
const clinicInstructions = ["AGENTS.md", "brain/brain.md"];
const draft = (agentId, input, extraPrompts = {}) => ({
  instructions: [`agents/${agentId}/brain.md`],
  prompts: { request: { ...fields("agentId event patientId visitId"), input }, retry: { validationMessages: [true] }, ...extraPrompts },
  tools: {},
});

function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

export const modelDataInventory = freeze({
  clinic: {
    chat: {
      instructions: clinicInstructions,
      prompts: { turn: fields("staffMessage recoveryNote") },
      tools: {
        list_patients: { arguments: {}, result: [fields("id name species ownerFirstName")] },
        find_patient: { arguments: fields("id name ownerName"), result: clinicPatient, ambiguous: { ambiguous: true, candidates: [patientCandidate] } },
        list_visits: { arguments: fields("patientId"), result: [clinicVisit] },
        ...proposals,
      },
    },
    intake: {
      instructions: clinicInstructions,
      prompts: { turn: fields("uploadedText recoveryNote") },
      tools: proposals,
    },
  },
  "rx-recommendation": {
    rx: {
      instructions: ["agents/rx-recommendation/AGENTS.md", "agents/rx-recommendation/brain.md"],
      prompts: { request: fields("requesterRole patientId visitId species question"), retry: { validationMessages: [true] } },
      tools: {
        find_patient: { arguments: fields("id name ownerName"), result: patient, ambiguous: { ambiguous: true, candidates: [rxPatientCandidate] } },
        list_visits: { arguments: fields("patientId"), result: [rxVisit] },
        search_approved_drugs: {
          arguments: fields("query species"),
          header: fields("source asOf"),
          result: { ...fields("species totalMatches unsupportedSpecies"), results: [fdaDrug] },
        },
        get_approved_drug: { arguments: fields("cfr"), header: fields("source asOf"), result: fdaDrug },
      },
    },
  },
  "bill-draft": {
    draft: draft("bill-draft", { services: [fields("source text")], alreadyBilled: [true], feeSchedule: [fields("code description type")] }),
  },
  "visit-summary": {
    draft: draft("visit-summary", { ...fields("petName species reasonForVisit diagnosis"), treatmentNotes: [true], medicationNames: [true] }),
  },
  "owner-reminder": {
    draft: draft("owner-reminder", fields("task petName species reason ownerFirstName"), {
      recheck: { ...fields("agentId event patientId visitId"), input: fields("task petName species reason diagnosis") },
    }),
  },
  triage: {
    draft: draft("triage", { ...fields("species breed approximateAge dateOfBirth complaint"), specialties: [true] }),
  },
});

// Recursively select fields from untrusted stored and imported records. Legacy
// records may have objects at scalar keys, so never copy a scalar slot blindly.
export function projectModelFields(value, shape) {
  if (value == null) return value;
  if (shape === true) return ["string", "number", "boolean"].includes(typeof value) ? value : undefined;
  if (Array.isArray(shape)) return Array.isArray(value) ? value.map((entry) => projectModelFields(entry, shape[0])) : undefined;
  if (typeof value !== "object" || Array.isArray(value)) return undefined;
  const projected = {};
  for (const [key, childShape] of Object.entries(shape)) {
    if (!Object.hasOwn(value, key)) continue;
    const child = projectModelFields(value[key], childShape);
    if (child !== undefined) projected[key] = child;
  }
  return projected;
}

function fieldPaths(shape, prefix = "") {
  if (shape === true) return [prefix];
  if (Array.isArray(shape)) return fieldPaths(shape[0], `${prefix}[]`);
  return Object.entries(shape).flatMap(([key, child]) => fieldPaths(child, prefix ? `${prefix}.${key}` : key));
}

export function renderModelDataInventory() {
  const lines = ["| Agent and context | Input | Fields or instruction files |", "| --- | --- | --- |"];
  const display = (entries) => entries.length ? entries.map((entry) => `\`${entry}\``).join(", ") : "None";
  for (const [agent, contexts] of Object.entries(modelDataInventory)) {
    for (const [context, entry] of Object.entries(contexts)) {
      const row = (source, paths) => lines.push(`| ${agent} / ${context} | ${source} | ${display(paths)} |`);
      row("System instructions", entry.instructions);
      for (const [name, shape] of Object.entries(entry.prompts)) row(`Prompt ${name}`, fieldPaths(shape));
      for (const [name, parts] of Object.entries(entry.tools)) {
        for (const [part, shape] of Object.entries(parts)) row(`\`${name}\` ${part}`, fieldPaths(shape));
      }
    }
  }
  return lines.join("\n");
}
