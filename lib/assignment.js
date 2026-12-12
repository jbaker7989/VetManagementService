// Assigns a veterinarian to a pet's care from the UI: updates the pet's open visit,
// or checks the pet in with a new visit when it has none.
//
// #24: the open-visit decision and the write are ONE authority transaction (store.assignOpenVisit), so
// concurrent check-ins from any number of processes are linearized by the datastore, not by this module.

import { z } from "zod";
import { visitFields } from "./schema.js";

export const AssignRequest = z.object({
  veterinarianId: z.string().min(1).max(50).nullable(),
  reasonForVisit: visitFields.reasonForVisit,
});

const httpError = (status, message) => Object.assign(new Error(message), { status, expose: true });

// Resolves to the committed visit record (the original API).
export async function assignVeterinarian({ dataStore, roster, patientId, input, context }) {
  const request = AssignRequest.safeParse(input);
  if (!request.success) throw httpError(400, request.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  const { veterinarianId, reasonForVisit } = request.data;

  // Not authoritative: keeps "unknown patient" (404) ahead of "unknown vet" (400). The transaction re-checks it.
  const patient = await dataStore.findPatient({ id: patientId });
  if (!patient) throw httpError(404, "Patient not found");

  let assignedVeterinarian = null;
  if (veterinarianId !== null) {
    const vet = await roster.get(veterinarianId);
    if (!vet) throw httpError(400, `Unknown veterinarianId ${veterinarianId}`);
    assignedVeterinarian = vet.name;
  }

  const { record } = await dataStore.assignOpenVisit({ patientId: patient.id, veterinarianId, assignedVeterinarian, reasonForVisit }, context);
  return record;
}
