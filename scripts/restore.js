#!/usr/bin/env node
// Admin-only recovery tool for the clinic datastore; deliberately not exposed over HTTP.
// Every command goes through the transactional authority (lib/store.js): restore and revert are
// recovery transactions that keep all prior audit events and record their own evidence.
// Stop the server before restoring or reverting (see README, "Backups and recovery").

import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createBackups } from "../lib/backups.js";
import { createStore } from "../lib/store.js";
import { configuredAuthority } from "../lib/storage/select.js";

const USAGE = `Usage: npm run restore -- <command> [--data-dir <dir>]
  list-snapshots                list point-in-time snapshots
  list-changes                  list recorded record changes with their audit event ids
  restore <snapshot-id> [--force-prescription --reason "<text>"]
                                restore both collections from a snapshot (one recovery transaction)
  revert <change-id> [--force] [--force-prescription --reason "<text>"] [--remove-prescriptions --reason "<text>"]
                                undo one change (refuses if the record changed since; --force overrides that)
                                Restore and revert refuse to remove or rewrite a saved prescription record
                                (5-year retention). --force-prescription with a 10 to 500 character --reason
                                overrides that; it is audited as prescription.force_removed and the entries
                                stay in the protected revision history.
                                Restore and revert also refuse to leave an extra-label record that the
                                patient's species would no longer allow (a food-animal or unrecorded
                                species needs a withdrawal time); the refusal names the visit. The same
                                --force-prescription --reason overrides it (never --force); it is audited
                                as prescription.force_species and the entries stay in the protected
                                revision history.
                                Revert never deletes a patient that visits still reference (not even with
                                --force): revert or reassign the visits first. Deleting a visit that has
                                medication entries needs --remove-prescriptions with a 10 to 500 character
                                --reason; it is audited as visit.revert_prescription_removed and the entries
                                stay in the protected revision history.
  export-events [--after <n>]   print committed audit events as NDJSON, ordered by sequence (dedupe by eventId)
  verify                        check datastore integrity, clinic binding and audit health`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "data-dir": { type: "string", default: path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "agent-home", "memory") },
    force: { type: "boolean", default: false },
    "force-prescription": { type: "boolean", default: false },
    "remove-prescriptions": { type: "boolean", default: false },
    reason: { type: "string" },
    after: { type: "string", default: "0" },
  },
});
const [command, id] = positionals;
const dataDir = path.resolve(values["data-dir"]);
const store = createStore({
  patientsPath: path.join(dataDir, "patients.json"),
  visitsPath: path.join(dataDir, "visits.json"),
  authority: configuredAuthority(), // #140: VET_STORAGE selects SQLite (default) or PostgreSQL
});
const backups = createBackups({
  patientsPath: path.join(dataDir, "patients.json"),
  visitsPath: path.join(dataDir, "visits.json"),
  dir: path.join(dataDir, "backups"),
  store,
});

// #53: --reason only means something with --force-prescription (or, for revert, #90's --remove-prescriptions),
// and each of those flags always needs one.
function prescriptionOverride({ allowRemove = false } = {}) {
  const force = values["force-prescription"];
  const remove = values["remove-prescriptions"];
  if (remove && !allowRemove) throw new Error("--remove-prescriptions is only used with revert");
  if (values.reason !== undefined && !force && !remove) throw new Error("--reason is only used with --force-prescription or --remove-prescriptions");
  for (const flag of ["force-prescription", "remove-prescriptions"]) {
    if (values[flag] && values.reason === undefined) throw new Error(`--${flag} needs --reason "<text>" (10 to 500 characters)`);
  }
  return {
    ...(force ? { forcePrescription: { reason: values.reason } } : {}),
    ...(remove ? { removePrescriptions: { reason: values.reason } } : {}),
  };
}

let removed = 0;
let removedEntries = 0;
let forcedSpecies = 0;
const onCommitted = (result) => {
  removed = result?.removedPrescriptions ?? 0;
  removedEntries = result?.removedMedications ?? 0;
  forcedSpecies = result?.forcedSpeciesVisits ?? 0;
};
const removedNote = () => (removed ? `; removed ${removed} saved prescription record${removed === 1 ? "" : "s"} (audited as prescription.force_removed, kept in revision history)` : "") +
  (removedEntries ? `; removed ${removedEntries} medication entr${removedEntries === 1 ? "y" : "ies"} with the visit (audited as visit.revert_prescription_removed, kept in revision history)` : "") +
  (forcedSpecies ? `; overrode the species check for ${forcedSpecies} visit${forcedSpecies === 1 ? "" : "s"} (audited as prescription.force_species, kept in revision history)` : "");

try {
  if (command === "list-snapshots") {
    for (const s of await backups.listSnapshots()) {
      console.log(`${s.id}  ${s.createdAt}  ${s.trigger}  ${s.patients} patients, ${s.visits} visits`);
    }
  } else if (command === "list-changes") {
    for (const c of await backups.listChanges()) {
      const kind = c.revertOf ? "reverted" : c.before ? "updated" : "created";
      console.log(`${c.id}  ${c.at ?? "-"}  ${c.source ?? "unknown"}  session=${c.sessionId ?? "-"}  event=${c.eventId ?? "legacy"}  ${kind} ${c.type ?? "-"} ${c.recordId ?? "-"}`);
    }
  } else if (command === "restore" && id) {
    const safetyId = await backups.restoreSnapshot(id, { ...prescriptionOverride(), onCommitted });
    console.log(`Restored snapshot ${id}; previous state saved as snapshot ${safetyId}${removedNote()}`);
  } else if (command === "revert" && id) {
    const safetyId = await backups.revertChange(id, { force: values.force, ...prescriptionOverride({ allowRemove: true }), onCommitted });
    console.log(`Reverted change ${id}; previous state saved as snapshot ${safetyId}${removedNote()}`);
  } else if (command === "export-events") {
    if (!/^\d{1,15}$/.test(values.after)) throw new Error("--after must be a non-negative sequence number");
    let after = Number(values.after);
    for (;;) {
      const page = await store.listAuditEvents({ afterSequence: after, limit: 1000 });
      for (const event of page) process.stdout.write(JSON.stringify(event) + "\n");
      if (page.length < 1000) break;
      after = page.at(-1).sequence;
    }
  } else if (command === "verify") {
    await store.checkReady();
    const health = await store.getAuditHealth();
    if (health.status !== "ok") throw new Error("Audit storage unavailable");
    console.log(`ok  events=${health.eventCount}  lastSequence=${health.lastSequence}  clinicBound=${health.clinicBound}`);
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
} catch (err) {
  console.error(`error: ${err.message}`);
  process.exitCode = 1;
} finally {
  await store.close();
}
