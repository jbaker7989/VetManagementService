// Simple JSON-file-backed data store for patients + visits.
// All reads/writes are serialized per-file so concurrent tool calls / requests can't race.
// Every mutation snapshots the data first and logs a before/after entry (see lib/backups.js).

import path from "node:path";
import { constants, promises as fs } from "node:fs";
import crypto from "node:crypto";
import { createBackups } from "./backups.js";
import { readJson, writeJson } from "./jsonFile.js";
import { mapStrings, stripControlChars } from "./intake.js";
import { validateStoredCollection } from "./storedRecords.js";

const locks = new Map();

function withLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(
    key,
    next.catch(() => {}),
  );
  return next;
}

function nextId(records, prefix) {
  let max = 0;
  for (const r of records) {
    const m = /^[a-z]+-(\d+)$/i.exec(r.id || "");
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}-${String(max + 1).padStart(4, "0")}`;
}

export function createStore({ patientsPath, visitsPath }) {
  const backupDir = path.join(path.dirname(patientsPath), "backups");
  const backups = createBackups({ patientsPath, visitsPath, dir: backupDir });
  async function bindClinic(clinicId) {
    if (path.dirname(patientsPath) !== path.dirname(visitsPath) || typeof clinicId !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(clinicId)) {
      throw new Error("Invalid clinic storage binding");
    }
    const directory = path.dirname(patientsPath);
    const marker = path.join(directory, ".clinic-id");
    const readMarker = async () => {
      const stat = await fs.lstat(marker);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Invalid clinic storage binding");
      return (await fs.readFile(marker, "utf8")).trim();
    };
    try {
      if (await readMarker() !== clinicId) throw new Error("Clinic storage binding does not match configured clinic");
      return;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const temporary = path.join(directory, `.clinic-id-${process.pid}-${crypto.randomBytes(8).toString("hex")}`);
    const handle = await fs.open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(`${clinicId}\n`, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await fs.link(temporary, marker);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    } finally {
      await fs.rm(temporary, { force: true });
    }
    if (await readMarker() !== clinicId) throw new Error("Clinic storage binding does not match configured clinic");
  }

  function listPatients() {
    return withLock(patientsPath, () => readJson(patientsPath));
  }

  function listVisits() {
    return withLock(visitsPath, () => readJson(visitsPath));
  }

  async function checkReady() {
    const [patients, visits] = await Promise.all([listPatients(), listVisits()]);
    validateStoredCollection("patients", patients);
    validateStoredCollection("visits", visits);
    const directories = new Set([path.dirname(patientsPath), path.dirname(visitsPath)]);
    for (const directory of directories) {
      if (!(await fs.stat(directory)).isDirectory()) throw new Error("Invalid clinic storage directory");
      await fs.access(directory, constants.W_OK | constants.X_OK);
    }
    try {
      if (!(await fs.stat(backupDir)).isDirectory()) throw new Error("Invalid backup storage directory");
      await fs.access(backupDir, constants.W_OK | constants.X_OK);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  async function findPatient({ id, name, ownerName }) {
    const patients = await listPatients();
    if (id) return patients.find((p) => p.id === id) || null;
    if (name) {
      const nameLower = name.toLowerCase();
      const ownerLower = (ownerName || "").toLowerCase();
      return (
        patients.find(
          (p) =>
            typeof p.name === "string" && p.name.toLowerCase() === nameLower &&
            (!ownerName || (p.owner?.name || "").toLowerCase() === ownerLower),
        ) || null
      );
    }
    return null;
  }

  // context: { source, sessionId } of whoever is making the change, recorded in the change log.
  async function upsertPatient(input, context = {}) {
    return withLock(patientsPath, async () => {
      const fields = mapStrings(input, stripControlChars);
      const patients = await readJson(patientsPath);
      const now = new Date().toISOString();
      let record;
      let before = null;

      if (fields.id) {
        const idx = patients.findIndex((p) => p.id === fields.id);
        if (idx === -1) throw new Error(`No patient with id ${fields.id}`);
        before = patients[idx];
        record = { ...patients[idx], ...fields, owner: { ...patients[idx].owner, ...(fields.owner || {}) } };
        record.updatedAt = now;
        if (Object.prototype.hasOwnProperty.call(fields, "isActive")) {
          record.deathDate = fields.isActive ? null : fields.deathDate || now;
        }
        patients[idx] = record;
      } else {
        record = {
          id: nextId(patients, "p"),
          name: fields.name,
          species: fields.species,
          breed: fields.breed ?? "mixed/unknown",
          sex: fields.sex ?? "unknown",
          neutered: fields.neutered ?? false,
          dateOfBirth: fields.dateOfBirth ?? null,
          approximateAge: fields.approximateAge ?? null,
          weightKg: fields.weightKg ?? null,
          distinguishingCharacteristics: fields.distinguishingCharacteristics ?? null,
          owner: {
            name: fields.owner?.name ?? null,
            phone: fields.owner?.phone ?? null,
            email: fields.owner?.email ?? null,
            address: fields.owner?.address ?? null,
          },
          createdAt: now,
          updatedAt: now,
          isActive: true,
          deathDate: null,
        };
        patients.push(record);
      }

      await backups.snapshot("before-change");
      await writeJson(patientsPath, patients);
      await backups.recordChange(context, "patient", before, record);
      return record;
    });
  }

  async function upsertVisit(input, context = {}) {
    return withLock(visitsPath, async () => {
      const fields = mapStrings(input, stripControlChars);
      const visits = await readJson(visitsPath);
      const now = new Date().toISOString();
      let record;
      let before = null;

      const costs = fields.costs ?? undefined;
      const totalCost = costs ? costs.reduce((sum, c) => sum + (Number(c.amount) || 0), 0) : undefined;

      if (fields.id) {
        const idx = visits.findIndex((v) => v.id === fields.id);
        if (idx === -1) throw new Error(`No visit with id ${fields.id}`);
        const existing = visits[idx];
        before = existing;
        record = {
          ...existing,
          ...fields,
          treatmentLog: fields.treatmentLog ? [...(existing.treatmentLog || []), ...fields.treatmentLog] : existing.treatmentLog,
          medications: fields.medications ? [...(existing.medications || []), ...fields.medications] : existing.medications,
          costs: costs ?? existing.costs,
          totalCost: totalCost ?? existing.totalCost,
          followUp: fields.followUp ? { ...existing.followUp, ...fields.followUp } : existing.followUp,
        };
        record.updatedAt = now;
        visits[idx] = record;
      } else {
        record = {
          id: nextId(visits, "v"),
          patientId: fields.patientId,
          intakeType: fields.intakeType ?? "walk-in",
          scheduledAt: fields.scheduledAt ?? null,
          checkedInAt: fields.checkedInAt ?? now,
          assignedVeterinarian: fields.assignedVeterinarian ?? null,
          reasonForVisit: fields.reasonForVisit ?? null,
          diagnosis: fields.diagnosis ?? null,
          status: fields.status ?? "checked-in",
          treatmentLog: fields.treatmentLog ?? [],
          medications: fields.medications ?? [],
          costs: costs ?? [],
          totalCost: totalCost ?? 0,
          followUp: fields.followUp ?? { scheduled: false, date: null, reason: null },
          createdAt: now,
          updatedAt: now,
        };
        visits.push(record);
      }

      await backups.snapshot("before-change");
      await writeJson(visitsPath, visits);
      await backups.recordChange(context, "visit", before, record);
      return record;
    });
  }

  // Scheduled snapshot: holds both file locks so it never captures a half-finished write.
  function snapshot() {
    return withLock(patientsPath, () => withLock(visitsPath, () => backups.snapshot("scheduled")));
  }

  return { listPatients, listVisits, checkReady, bindClinic, findPatient, upsertPatient, upsertVisit, snapshot };
}
