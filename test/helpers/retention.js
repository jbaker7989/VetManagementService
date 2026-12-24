// #53 shared synthetic fixtures. K4_DDL is the EXACT controlled_substance_log DDL from contract K4
// (docs/product/02-planning-and-alignment/plan-dev-round-5.md). #51 owns the production table; this branch's
// tests create it with the same text so the archive reads exactly what #51 writes.
import crypto from "node:crypto";
import path from "node:path";
import os from "node:os";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { AUTHORITY_FILE } from "../../lib/storage/sqliteAuthority.js";
import { createVeterinarianRoster } from "../../lib/veterinarians.js";
import { createTempStore } from "./app.js";

export const K4_DDL = `CREATE TABLE IF NOT EXISTS controlled_substance_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, entry_id TEXT NOT NULL UNIQUE, visit_id TEXT NOT NULL, patient_id TEXT NOT NULL,
  drug_name TEXT NOT NULL, fda_reference TEXT, schedule TEXT NOT NULL, quantity REAL NOT NULL, units TEXT NOT NULL,
  prescribed_by TEXT NOT NULL, dea_registration TEXT NOT NULL, prescribed_at TEXT NOT NULL, approved_by TEXT NOT NULL,
  event_id TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL UNIQUE);
INSERT OR IGNORE INTO meta (key, value) VALUES ('controlled_substance_schema_version', '1');`;

export const authorityFile = (temp) => path.join(path.dirname(temp.patientsPath), AUTHORITY_FILE);

// Opens a second connection to the authority, as #51's migration would, and runs the K4 DDL.
export function createControlledSubstanceLog(file) {
  const db = new DatabaseSync(file);
  try { db.exec(K4_DDL); } finally { db.close(); }
}

// Appends synthetic, hash-linked K4 rows (no real drugs, people or DEA numbers).
export function insertControlledRows(file, count, { startAt = 1 } = {}) {
  const db = new DatabaseSync(file);
  try {
    let prev = db.prepare("SELECT hash FROM controlled_substance_log ORDER BY seq DESC LIMIT 1").get()?.hash ?? "0".repeat(64);
    const insert = db.prepare(`INSERT INTO controlled_substance_log (entry_id, visit_id, patient_id, drug_name, fda_reference, schedule,
      quantity, units, prescribed_by, dea_registration, prescribed_at, approved_by, event_id, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (let i = startAt; i < startAt + count; i += 1) {
      const row = [`entry-${i}`, `visit-${i}`, `patient-${i}`, "Synthetic Schedule Drug", i % 2 ? "21 CFR 000.000" : null, "II",
        2.5 * i, "tablets", "Dr. Synthetic Vet", "AS0000000", `2026-12-${String(10 + (i % 15)).padStart(2, "0")}T10:00:00.000Z`, "staff-1", `event-${i}`];
      const hash = crypto.createHash("sha256").update(`${prev}${JSON.stringify(row)}`).digest("hex");
      insert.run(...row, prev, hash);
      prev = hash;
    }
  } finally { db.close(); }
}

export const MEDICATION = Object.freeze({
  name: "Synthetic Amoxicillin", dosage: "10 mg/kg", frequency: "twice daily", route: "oral", instructions: "With food",
  prescribedBy: "Dr. Synthetic Vet",
});

// A temp clinic store with a synthetic roster and location, one patient and one visit.
export async function prescriptionStore({ visits } = {}) {
  const rosterDir = await mkdtemp(path.join(os.tmpdir(), "vet-retention-roster-"));
  const rosterPath = path.join(rosterDir, "veterinarians.json");
  await writeFile(rosterPath, JSON.stringify([{ id: "v1", name: "Dr. Synthetic Vet", staffId: "vet" }]));
  const temp = await createTempStore({
    patients: [{ id: "p-0001", name: "SyntheticPet", species: "dog", owner: { name: "Synthetic Owner" } }],
    visits: visits ?? [{ id: "v-0001", patientId: "p-0001", status: "checked-in", assignedVeterinarian: "Dr. Synthetic Vet", medications: [] }],
    storeOptions: { veterinarians: createVeterinarianRoster({ path: rosterPath }) },
  });
  const close = temp.close;
  return { ...temp, async close() { await close(); await rm(rosterDir, { recursive: true, force: true }); } };
}
