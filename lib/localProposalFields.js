import { z } from "zod";
import { patientFields, visitFields } from "./schema.js";
import { costsError } from "./billing.js";

const name = z.string().trim().min(1).max(200);
const patientInput = z.strictObject({ owner: patientFields.owner.unwrap().strict().optional() });
const visitInput = z.strictObject({
  assignedVeterinarian: name.optional(),
  performedBy: z.array(name).max(50).optional(),
  prescribedBy: z.array(name.nullable()).max(50).optional(),
  costs: visitFields.costs,
});

export function localFieldsInvalid(message) {
  return Object.assign(new Error(message), { code: "LOCAL_FIELDS_INVALID", status: 422, expose: true });
}

export function localProposalEntry(tool, existing) {
  if (tool === "upsert_patient") return { kind: "patient", ...(existing ? { existing: true } : {}) };
  const costs = (existing?.costs ?? []).filter(({ type }) => type !== "office-charge")
    .map(({ item, type, amount, reason }) => ({ item, type, amount, ...(reason === undefined ? {} : { reason }) }));
  return { kind: "visit", costs };
}

export function mergeLocalProposalFields(tool, params, input) {
  const result = (tool === "upsert_patient" ? patientInput : visitInput).safeParse(input === undefined ? {} : input);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw localFieldsInvalid(issue?.path[0] === "costs" ? issue.message : "Check the private fields on the proposal card.");
  }
  if (tool === "upsert_patient") {
    const { owner } = result.data;
    return owner && Object.keys(owner).length ? { ...params, owner: { ...params.owner, ...owner } } : params;
  }

  const { assignedVeterinarian, performedBy, prescribedBy, costs } = result.data;
  if ((performedBy?.length ?? 0) !== (params.treatmentLog?.length ?? 0)) {
    throw localFieldsInvalid("Enter who performed each treatment shown in the proposal.");
  }
  if (prescribedBy && prescribedBy.length !== (params.medications?.length ?? 0)) {
    throw localFieldsInvalid("Check the prescriber fields for the medications shown in the proposal.");
  }
  const problem = costs && costsError(costs);
  if (problem) throw localFieldsInvalid(problem);
  return {
    ...params,
    ...(assignedVeterinarian ? { assignedVeterinarian } : {}),
    ...(performedBy?.length ? { treatmentLog: params.treatmentLog.map((entry, index) => ({ ...entry, performedBy: performedBy[index] })) } : {}),
    ...(prescribedBy?.length ? { medications: params.medications.map((entry, index) =>
      prescribedBy[index] ? { ...entry, prescribedBy: prescribedBy[index] } : entry) } : {}),
    ...(costs ? { costs } : {}),
  };
}
