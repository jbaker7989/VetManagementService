// #89: the name-lookup cap and the ambiguity refusal, shared by lib/store.js and lib/intake.js (store.js imports
// intake.js, so these live here rather than in either).

// A name lookup returns at most this many patients. Enough for staff to tell the animals apart from species, breed and
// owner first name; small enough to keep the model's view short.
export const MAX_PATIENT_MATCHES = 10;

// A single-record lookup by name that matches several patients refuses instead of picking one. The message names no
// patient, so it is safe on every public error path; count is how many matched (at most MAX_PATIENT_MATCHES).
export class AmbiguousPatientError extends Error {
  constructor(count) {
    super("Several patients match that name; use the patient id");
    this.name = "AmbiguousPatientError";
    this.code = "PATIENT_AMBIGUOUS";
    this.status = 409;
    this.expose = true;
    this.count = count;
  }
}
