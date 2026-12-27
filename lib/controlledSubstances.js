// Controlled-substance prescription records and log (#51, MA-09).
//
// A medication entry whose drug is DEA-scheduled (lib/rx/dea.js scheduleForEntry) is saved only when
//   (a) the change came through an approval whose prescriber status was prescriber-only, for this prescriber,
//   (b) that prescriber has a DEA registration on the roster that has not expired on the prescribing date (UTC),
//   (c) quantityDispensed and quantityUnits are present and valid.
// The store then sets deaSchedule and deaRegistration, and writes one controlled_substance_log row per entry in
// the SAME transaction as the visit write (lib/storage/sqliteAuthority.js, append-only, hash-chained).
//
// Row hash: sha256(prev_hash + stableStringify(row without seq and hash)), with the agent_messages canonicaliser.

import crypto from "node:crypto";
import { stableStringify } from "./auditEvents.js";
import { csvCell } from "./auditHistory.js";
import { deaRegistrationProblem, isIsoDate } from "./veterinarians.js";
import { PrescriptionRecordError } from "./prescriptions.js";
import { hasNonLatinLetter, normalizeMedicationName } from "./rx/dea.js";

export const QUANTITY_UNITS = Object.freeze(["tablets", "capsules", "mL", "mg", "g", "patches", "units"]);
export const MAX_QUANTITY_DISPENSED = 10000;
export const GENESIS_HASH = "0".repeat(64);
export const CONTROLLED_EXPORT_ACTION = "controlled_substance.export";
export const MAX_EXPORT_DAYS = 366;
export const MAX_EXPORT_ROWS = 10000;
export const LOCAL_APPROVER = "local-development";

const norm = (name) => String(name ?? "").trim().replace(/\s+/g, " ").toLowerCase();

export const validQuantity = (entry) => typeof entry?.quantityDispensed === "number" && Number.isFinite(entry.quantityDispensed) &&
  entry.quantityDispensed > 0 && entry.quantityDispensed <= MAX_QUANTITY_DISPENSED && QUANTITY_UNITS.includes(entry.quantityUnits);

// K1 for every entry: quantityDispensed and quantityUnits are given together or not at all.
export const quantityPairProblem = (entry) => (entry?.quantityDispensed === undefined) !== (entry?.quantityUnits === undefined);

// Store boundary for NEW medication entries (before completion): each name is normalised (NFKC, Unicode format
// characters removed, whitespace collapsed) so an invisible character cannot hide a controlled name, and the saved
// entry and its log row carry that name. An empty name or a half-given quantity refuses the whole change.
export function normalizeNewMedications(medications) {
  const problems = new Set();
  const normalized = medications.map((entry) => {
    const name = normalizeMedicationName(entry?.name);
    if (!name) problems.add("a medication name is empty");
    else if (hasNonLatinLetter(name)) {
      problems.add(`"${name.slice(0, 200)}" contains letters outside the Latin script; a look-alike name could hide a controlled substance, ` +
        "which needs prescriber-only approval under its Latin-script name, so re-enter the name in Latin letters");
    }
    if (quantityPairProblem(entry)) problems.add(`"${name.slice(0, 200)}" needs quantityDispensed and quantityUnits together, or neither`);
    return { ...entry, name };
  });
  if (problems.size) throw new PrescriptionRecordError(`Prescription record incomplete: ${[...problems].join("; ")}. Nothing was saved.`);
  return normalized;
}

// The problems that stop one scheduled entry from being saved. requireApproval is false only for the read-only
// pre-check that runs before a proposal exists; the save always requires it.
export function controlledEntryProblems(entry, { schedule, vet, date, approval, requireApproval = true }) {
  const label = `"${String(entry?.name ?? "").slice(0, 200)}" (C-${schedule})`;
  const problems = [];
  if (requireApproval && !(approval?.prescriberOnly === true && norm(approval.prescribedBy) && norm(approval.prescribedBy) === norm(entry?.prescribedBy))) {
    problems.push(`${label} needs prescriber-only approval by its prescribing veterinarian`);
  }
  const registration = deaRegistrationProblem(vet ?? (entry?.prescribedBy ? { name: entry.prescribedBy } : null), date);
  if (registration) problems.push(`${label} cannot be prescribed: ${registration}`);
  if (!validQuantity(entry)) {
    problems.push(`${label} needs quantity dispensed and units (a number above 0 and at most ${MAX_QUANTITY_DISPENSED}, in ${QUANTITY_UNITS.join(", ")})`);
  }
  return problems;
}

// The log row for one saved scheduled entry, before chaining.
export function controlledLogRow({ entry, visit, approvedBy, eventId }) {
  return {
    entry_id: crypto.randomUUID(), visit_id: visit.id, patient_id: visit.patientId, drug_name: entry.name,
    fda_reference: entry.fdaReference ?? null, schedule: entry.deaSchedule, quantity: entry.quantityDispensed, units: entry.quantityUnits,
    prescribed_by: entry.prescribedBy, dea_registration: entry.deaRegistration, prescribed_at: entry.prescribedAt,
    approved_by: approvedBy, event_id: eventId,
  };
}

const HASHED_COLUMNS = Object.freeze([
  "entry_id", "visit_id", "patient_id", "drug_name", "fda_reference", "schedule", "quantity", "units",
  "prescribed_by", "dea_registration", "prescribed_at", "approved_by", "event_id", "prev_hash",
]);
export function controlledLogHash(prevHash, row) {
  const covered = Object.fromEntries(HASHED_COLUMNS.map((column) => [column, column === "prev_hash" ? prevHash : row[column] ?? null]));
  return crypto.createHash("sha256").update(prevHash + stableStringify(covered)).digest("hex");
}

// rows: the complete log in seq order. Returns { ok, count } or { ok: false, brokenAt, reason }.
export function verifyControlledLogChain(rows) {
  let prev = GENESIS_HASH;
  for (const row of rows) {
    if (row.prev_hash !== prev) return { ok: false, brokenAt: row.seq, reason: "previous hash does not match" };
    if (controlledLogHash(prev, row) !== row.hash) return { ok: false, brokenAt: row.seq, reason: "row hash does not match its content" };
    prev = row.hash;
  }
  return { ok: true, count: rows.length };
}

const badQuery = (message) => Object.assign(new Error(message), { status: 400, expose: true });

// GET /api/controlled-substances/export?from=YYYY-MM-DD&to=YYYY-MM-DD[&drug=<name>]
export function parseControlledExportQuery(query = {}) {
  for (const key of Object.keys(query)) if (!["from", "to", "drug"].includes(key)) throw badQuery(`Unknown export filter: ${key.slice(0, 40)}`);
  const { from, to, drug } = query;
  if (!isIsoDate(from) || !isIsoDate(to)) throw badQuery("from and to must both be YYYY-MM-DD dates");
  if (from > to) throw badQuery("from must not be after to");
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
  if (days > MAX_EXPORT_DAYS) throw badQuery(`The date range may cover at most ${MAX_EXPORT_DAYS} days`);
  if (drug !== undefined && (typeof drug !== "string" || !drug.trim() || drug.length > 200)) throw badQuery("drug must be 1 to 200 characters");
  return { from, to, drug: drug?.trim() };
}

// Rows prescribed on or between the two UTC dates, optionally whose drug name contains `drug` (case-insensitive).
export function filterControlledRows(rows, { from, to, drug }) {
  const wanted = drug ? norm(drug) : null;
  return rows.filter((row) => {
    const day = String(row.prescribed_at).slice(0, 10);
    return day >= from && day <= to && (!wanted || norm(row.drug_name).includes(wanted));
  });
}

const CSV_COLUMNS = Object.freeze([
  "seq", "prescribed_at", "drug_name", "schedule", "quantity", "units", "fda_reference", "prescribed_by", "dea_registration",
  "approved_by", "patient_id", "visit_id", "entry_id", "event_id", "prev_hash", "hash",
]);
// #196 trailing report columns: a correction row's kind and the entry it corrects, and each original row's state as of
// the export (status: Map original entry_id -> "voided" | "superseded", from the store's bounded lookup; "current"
// otherwise). A correction row's prescribed_at is when the correction was made, so it appears in that period's export.
const CORRECTION_COLUMNS = Object.freeze(["correction", "corrects_entry_id", "status"]);
const correctionOf = (entryId) => {
  const match = typeof entryId === "string" ? /^(void|amend):(.+)$/.exec(entryId) : null;
  return match ? { kind: match[1], correctsEntryId: match[2] } : null;
};

// Every cell quoted; spreadsheet formula starts are neutralised (lib/auditHistory.js csvCell).
export function controlledLogCsv(rows, { status = new Map() } = {}) {
  const lines = [[...CSV_COLUMNS, ...CORRECTION_COLUMNS].map(csvCell).join(",")];
  for (const row of rows) {
    const correction = correctionOf(row.entry_id);
    const derived = { correction: correction?.kind ?? "", corrects_entry_id: correction?.correctsEntryId ?? "",
      status: correction ? "" : status.get(row.entry_id) ?? "current" };
    lines.push([...CSV_COLUMNS.map((column) => csvCell(row[column])), ...CORRECTION_COLUMNS.map((column) => csvCell(derived[column]))].join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}
