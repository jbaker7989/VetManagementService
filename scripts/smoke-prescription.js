#!/usr/bin/env node
// Post-deploy prescription smoke test (#43). Run inside the deployed app container:
//
//   docker compose -f docker-compose.deploy.yml exec -T app node scripts/smoke-prescription.js            # staging
//   docker compose -f docker-compose.deploy.yml exec -T app node scripts/smoke-prescription.js --config-only  # production
//
// Full mode records one synthetic medication on a dedicated, clearly labelled smoke-test patient and visit
// (created once, reused on every later run) through the real store, then checks that the saved entry is a
// complete FDA prescription record: prescribing veterinarian, owner name, date and time, clinic location.
// It writes through the same SQLite authority as the running server (safe across processes), is attributed to
// the "deploy-smoke" system principal and audited like any change. --config-only writes nothing: it checks
// the clinic location, the veterinarian roster and that the store is ready. Exit code 0 = pass, 1 = fail.
// Output is one JSON line with no patient data beyond the synthetic smoke records.

import { catalogAge, catalogAgeConfig, readCatalogManifest, catalogWarning } from "../lib/rx/catalogAge.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createStore } from "../lib/store.js";
import { createClinicIdentity } from "../lib/clinicIdentity.js";
import { createVeterinarianRoster } from "../lib/veterinarians.js";
import { clinicLocation } from "../lib/prescriptions.js";

export const SMOKE_PATIENT = Object.freeze({
  name: "ZZ Deploy Smoke Test",
  species: "dog",
  ownerName: "Deploy Smoke Owner",
  note: "Synthetic record written by the deploy smoke test (scripts/smoke-prescription.js). Not a real animal.",
});
export const SMOKE_REASON = "Deploy smoke test (synthetic; not a real visit)";
export const SMOKE_MEDICATION = "Deploy smoke check (synthetic; never dispensed)";
const MAX_AGE_MS = 5 * 60 * 1000;

const defaultDataDir = () => process.env.VET_DATA_DIR
  ? path.resolve(process.env.VET_DATA_DIR)
  : path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "agent-home", "memory");

// Returns { ok, mode, checks: [{ name, ok, detail? }], patientId?, visitId? }. Never throws for a failed check.
export async function runPrescriptionSmoke({ dataDir = defaultDataDir(), env = process.env, configOnly = false, roster = createVeterinarianRoster(), now = () => Date.now(), catalogManifest = readCatalogManifest() } = {}) {
  const checks = [];
  const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok), ...(detail ? { detail } : {}) }); return Boolean(ok); };
  const result = (extra = {}) => ({ ok: checks.every((c) => c.ok), mode: configOnly ? "config-only" : "full", checks, ...extra });

  try {
    const age = catalogAge({ manifest: catalogManifest, now, ...catalogAgeConfig(env) });
    check("FDA catalog within age limit", !age.blocked, age.stale ? catalogWarning(age) : undefined);
    checks.at(-1).warning = age.stale && !age.blocked;
  } catch (error) { check("FDA catalog within age limit", false, error.message); }

  const location = clinicLocation(env);
  check("clinic location configured", location, location ? undefined : "VET_CLINIC_LOCATION is missing, blank or longer than 300 characters");
  let vets = [];
  try {
    vets = await roster.list();
    check("veterinarian roster readable", vets.length > 0, vets.length ? undefined : "the roster is empty");
  } catch (error) {
    check("veterinarian roster readable", false, error.message);
  }

  const store = createStore({
    patientsPath: path.join(dataDir, "patients.json"),
    visitsPath: path.join(dataDir, "visits.json"),
    clinicLocation: location,
  });
  try {
    const ready = await store.checkReady().then(() => true, (error) => (check("store ready", false, error.message), false));
    if (ready) check("store ready", true);
    if (configOnly || !checks.every((c) => c.ok)) return result();

    const identity = createClinicIdentity(env);
    const context = { source: "cli", actor: identity.system("deploy-smoke"), sessionId: "deploy-smoke" };
    const vet = vets[0].name;

    let patient = await store.findPatient({ name: SMOKE_PATIENT.name, ownerName: SMOKE_PATIENT.ownerName });
    if (!patient) {
      patient = await store.upsertPatient({
        name: SMOKE_PATIENT.name, species: SMOKE_PATIENT.species, owner: { name: SMOKE_PATIENT.ownerName },
        distinguishingCharacteristics: SMOKE_PATIENT.note,
      }, context);
    }
    let visit = (await store.listVisits()).find((v) => v.patientId === patient.id && v.reasonForVisit === SMOKE_REASON);
    if (!visit) {
      visit = await store.upsertVisit({ patientId: patient.id, reasonForVisit: SMOKE_REASON, assignedVeterinarian: vet, status: "closed" }, context);
    }

    const startedAt = now();
    const saved = await store.upsertVisit({
      id: visit.id,
      medications: [{
        name: SMOKE_MEDICATION, dosage: "0", frequency: "none", route: "none", prescribedBy: vet,
        instructions: "Synthetic entry from the deploy smoke test; no drug was prescribed or dispensed.",
      }],
    }, context);
    const entry = saved.medications.at(-1);
    check("medication saved", entry?.name === SMOKE_MEDICATION);
    check("prescribedBy is the roster veterinarian", entry?.prescribedBy === vet, `got ${JSON.stringify(entry?.prescribedBy)}`);
    check("ownerName comes from the patient record", entry?.ownerName === SMOKE_PATIENT.ownerName, `got ${JSON.stringify(entry?.ownerName)}`);
    check("location is VET_CLINIC_LOCATION", entry?.location === location, `got ${JSON.stringify(entry?.location)}`);
    const at = Date.parse(entry?.prescribedAt ?? "");
    check("prescribedAt is the save time", Number.isFinite(at) && Math.abs(at - startedAt) < MAX_AGE_MS, `got ${JSON.stringify(entry?.prescribedAt)}`);
    return result({ patientId: patient.id, visitId: visit.id, medicationCount: saved.medications.length });
  } catch (error) {
    check("smoke write", false, error.message);
    return result();
  } finally {
    await store.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { "config-only": { type: "boolean", default: false }, "data-dir": { type: "string" } } });
  const outcome = await runPrescriptionSmoke({ configOnly: values["config-only"], ...(values["data-dir"] ? { dataDir: path.resolve(values["data-dir"]) } : {}) });
  console.log(JSON.stringify(outcome));
  if (!outcome.ok) {
    for (const failed of outcome.checks.filter((c) => !c.ok)) console.error(`FAIL ${failed.name}${failed.detail ? `: ${failed.detail}` : ""}`);
    process.exit(1);
  }
}
