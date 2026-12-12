// #24 pure assignment decision: given the patient's visits (oldest first) as read INSIDE the authority's write
// transaction, decide whether a check-in assignment updates the open visit, creates one, or is rejected.
// No I/O: lib/store.js assignOpenVisit evaluates this under the write lock so the decision is authoritative.

// The most recent visit for the patient that is not closed, or null.
export const findOpenVisit = (visits, patientId) => visits.findLast((v) => v.patientId === patientId && v.status !== "closed") ?? null;

// Returns { kind: "update", visitId, fields } | { kind: "create", fields } | { kind: "reject", status, message }.
export function decideAssignment({ visits, patientId, veterinarianId, assignedVeterinarian, reasonForVisit }) {
  const open = findOpenVisit(visits, patientId);
  if (open) return { kind: "update", visitId: open.id, fields: { id: open.id, assignedVeterinarian } };
  if (veterinarianId === null) return { kind: "reject", status: 400, message: "No open visit to clear the veterinarian from" };
  if (typeof reasonForVisit !== "string" || !reasonForVisit.trim()) {
    return { kind: "reject", status: 400, message: "reasonForVisit is required to check in a pet with no open visit" };
  }
  return { kind: "create", fields: { patientId, reasonForVisit, assignedVeterinarian } };
}
