// #21 / cycle 1 R-3: a record ID must be nameable in an audit target or scope (lib/auditEvents.js
// token shape). Otherwise every disclosure of it fails closed while the clinic looks ready, so it is
// refused here (cutover and readiness) with a value-free message. IDs are never rewritten.
const AUDIT_REFERENCE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

function requireString(record, key, collection, { nullable = false, required = false } = {}) {
  if (!Object.hasOwn(record, key)) {
    if (required) throw new Error(`Invalid ${collection} record`);
    return;
  }
  const value = record[key];
  if (nullable && value === null) return;
  if (typeof value !== "string" || !value.trim()) throw new Error(`Invalid ${collection} record`);
}

function validatePatient(record) {
  requireString(record, "id", "patient", { required: true });
  requireString(record, "name", "patient", { nullable: true });
  requireString(record, "species", "patient", { nullable: true });
  if (Object.hasOwn(record, "owner") && record.owner !== null) {
    if (!plainObject(record.owner)) throw new Error("Invalid patient record");
    requireString(record.owner, "name", "patient owner", { nullable: true });
  }
}

function validateVisit(record) {
  requireString(record, "id", "visit", { required: true });
  requireString(record, "patientId", "visit", { nullable: true });
  for (const key of ["treatmentLog", "medications", "costs"]) {
    if (Object.hasOwn(record, key) && (!Array.isArray(record[key]) || record[key].some((entry) => !plainObject(entry)))) {
      throw new Error("Invalid visit record");
    }
  }
  if (Object.hasOwn(record, "costs") && record.costs.some((cost) => typeof cost.amount !== "number" || !Number.isFinite(cost.amount))) {
    throw new Error("Invalid visit record");
  }
  if (Object.hasOwn(record, "followUp") && record.followUp !== null && !plainObject(record.followUp)) {
    throw new Error("Invalid visit record");
  }
  if (Object.hasOwn(record, "totalCost") && (typeof record.totalCost !== "number" || !Number.isFinite(record.totalCost))) {
    throw new Error("Invalid visit record");
  }
}

export function validateStoredCollection(collection, records) {
  if (!Array.isArray(records)) throw new Error(`Invalid ${collection} collection`);
  const validator = collection === "patients" ? validatePatient : collection === "visits" ? validateVisit : null;
  if (!validator) throw new Error("Unknown stored collection");
  // Lookups and updates match the first row by exact ID, so a repeated ID within one collection is ambiguous.
  // IDs are compared only within the collection; the same value in patients and visits is not a conflict.
  const seen = new Set();
  for (const record of records) {
    if (!plainObject(record)) throw new Error(`Invalid ${collection} record`);
    validator(record);
    if (!AUDIT_REFERENCE_ID.test(record.id)) throw new Error(`Invalid ${collection} record identifier: identifier is not audit-referenceable`);
    if (seen.has(record.id)) throw new Error(`Invalid ${collection} collection: duplicate record identifier`);
    seen.add(record.id);
  }
  return true;
}
