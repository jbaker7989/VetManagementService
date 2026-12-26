// #74: a patient recorded as deceased (isActive false; the store sets deathDate with it) gets no Ask Rx consultation
// and no NEW prescription. The message is fixed, value-free text written for staff (lib/publicError.js: expose).
// Recorded prescriptions, protected history, revert and restore are not affected by this rule.
import { PrescriptionRecordError } from "./prescriptions.js";

export const PATIENT_DECEASED = "This patient is recorded as deceased";
export const PATIENT_DECEASED_CODE = "PATIENT_DECEASED";

export const isDeceased = (patient) => patient?.isActive === false;

// The Ask Rx route's refusal body ({ error, code }), shared so the route and the Rx agent's result say the same thing.
export const deceasedBody = () => ({ error: PATIENT_DECEASED, code: PATIENT_DECEASED_CODE });

// The store's refusal: a prescription record error, public by its code, so every write path shows the same text.
export const deceasedPrescriptionError = () => new PrescriptionRecordError(PATIENT_DECEASED);
