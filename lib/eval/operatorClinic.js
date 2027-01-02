// The operator-selected clinic for the trusted evaluation CLIs (scripts/eval-record.js, and scripts/eval.js with
// --clinic-catalog): absolute VET_DATA_DIR, the configured storage and VET_CLINIC_ID when bound. Never reached over HTTP.
import path from "node:path";

export async function openOperatorClinic(env = process.env) {
  const dir = env.VET_DATA_DIR;
  if (!dir || !path.isAbsolute(dir)) throw new Error("Recording requires absolute VET_DATA_DIR");
  const { createStore } = await import("../store.js");
  const { configuredAuthority } = await import("../storage/select.js");
  const { createClinicIdentity } = await import("../clinicIdentity.js");
  const store = createStore({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json"), authority: configuredAuthority(env) });
  try {
    await store.checkReady();
    const clinicId = createClinicIdentity(env).clinicId;
    if (clinicId) await store.bindClinic(clinicId);
    return { store, clinicId };
  } catch (error) { await store.close?.(); throw error; }
}

// #163 (#138): install the clinic's active drug catalog in this process, read-only, so a specialist report measures and is
// checked against the catalog that clinic actually runs. null when the clinic has none (the reviewed files apply).
export async function useClinicCatalog(store) {
  const { refreshActiveCatalog } = await import("../referenceData.js");
  return (await refreshActiveCatalog({ authority: store.authority })) ?? null;
}
