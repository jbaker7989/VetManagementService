import { DatabaseSync } from "node:sqlite";
import { createClinicIdentity } from "../../lib/clinicIdentity.js";

export const CLINIC = "photo-north";
export const OTHER = "photo-south";
export function signedInStaff(clinicId) {
  const identity = createClinicIdentity({ VET_CLINIC_ID: clinicId, VET_STAFF_MEMBERS: JSON.stringify([
    { sub: "oidc|photo-test", id: "photo-staff", role: "staff" },
  ]) });
  return { actor: identity.staff("oidc|photo-test") };
}

export const staff = signedInStaff(CLINIC);
export async function photoPatient(store, clinicId = CLINIC) {
  const context = signedInStaff(clinicId);
  await store.bindClinic(clinicId);
  const patient = await store.upsertPatient({ name: "Synthetic photo patient", species: "cat" }, context);
  const visit = await store.upsertVisit({ patientId: patient.id }, context);
  return { patient, visit };
}

export const rendition = (bytes, width = 8, height = 4) => ({ bytes: Buffer.from(bytes), width, height, mimeType: "image/webp" });
export const photoInput = (patientId, visitId, label = "synthetic") => ({
  patientId, visitId, main: rendition(`${label} main`), thumbnail: rendition(`${label} thumb`, 4, 2),
});

// Fixture-only privileged operations for failure injection and counts. Normal traffic uses the existing app-role factory.
export async function sqlOf(fixture, sql, { app = false } = {}) {
  if (fixture.owner) return (await (app ? fixture.pool : fixture.owner).query(sql)).rows;
  const db = new DatabaseSync(fixture.authority.file);
  try { return db.prepare(sql).all(); } finally { db.close(); }
}

export async function failWrites(fixture, table, when = "TRUE") {
  const trigger = "photo_test_failure";
  if (fixture.owner) {
    await sqlOf(fixture, `CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture failure'; END $$`);
    await sqlOf(fixture, `CREATE TRIGGER ${trigger} BEFORE INSERT ON ${table} FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION ${trigger}()`);
    return () => sqlOf(fixture, `DROP TRIGGER ${trigger} ON ${table}; DROP FUNCTION ${trigger}()`);
  }
  await sqlOf(fixture, `CREATE TRIGGER ${trigger} BEFORE INSERT ON ${table} WHEN ${when} BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`);
  return () => sqlOf(fixture, `DROP TRIGGER ${trigger}`);
}
