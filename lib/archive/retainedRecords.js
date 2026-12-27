// #53 MA-11 retained-table archive records. Pure functions, no I/O.
// Each row of a retained table (lib/storage/retainedTables.js, contract K5) becomes one record in its own
// archiveClass, sequenced by the table's seq. Records go through the SAME manifest pipeline as audit events
// (lib/archive/batch.js): per-record hash, per-class chain seeded by the previous batch hash, batch hash and
// Ed25519 signature. Only the manifest format string differs (RETAINED_MANIFEST_FORMAT), so an audit verifier never
// mistakes a table-row batch for audit evidence and vice versa.
//
// Record shape (closed): { schemaVersion: 1, table, sequence: seq, eventId: <the row's unique id>, clinicId: <the
// volume's bound clinic>, row: { <every allowlisted column> } }. Values are copied verbatim as stored (text,
// finite numbers, null), so the table's own prev_hash -> hash chain can be re-checked from the archive.
import { LEGACY_RETAINED_COLUMNS, RETAINED_COLUMNS, RETAINED_ID_COLUMN, minRetentionDays, retainedEntry } from "../storage/retainedTables.js";
import { canonicalJson } from "./canonical.js";
import { archiveError } from "./errors.js";

export const RETAINED_MANIFEST_FORMAT = "vetscribe.retained-archive.batch";
export const RETAINED_RECORD_SCHEMA_VERSION = 1;
export const RETAINED_RECORD_FIELDS = Object.freeze(["schemaVersion", "table", "sequence", "eventId", "clinicId", "row"]);
const MAX_TEXT = 256 * 1024;
const MAX_ID = 256;

const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function projectRetainedRow(table, raw, { clinicId }) {
  const invalid = () => archiveError("ARCHIVE_EVENT_INVALID");
  const columns = RETAINED_COLUMNS[table];
  if (!columns || !plainObject(raw)) throw invalid();
  const sequence = raw.seq;
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw invalid();
  const row = {};
  // #56: a source row from before the hop columns existed has none; they are archived as null (hash unchanged).
  const optional = LEGACY_RETAINED_COLUMNS[table] ? columns.filter((column) => !LEGACY_RETAINED_COLUMNS[table].includes(column)) : [];
  for (const column of columns) {
    const value = raw[column] === undefined && optional.includes(column) ? null : raw[column];
    if (value === null) row[column] = null;
    else if (typeof value === "string" && value.length <= MAX_TEXT) row[column] = value;
    else if (typeof value === "number" && Number.isFinite(value)) row[column] = value;
    else throw invalid();
  }
  const id = row[RETAINED_ID_COLUMN[table]];
  if (typeof id !== "string" || id.length === 0 || id.length > MAX_ID) throw invalid();
  if (typeof row.hash !== "string" || !row.hash || typeof row.prev_hash !== "string" || !row.prev_hash) throw invalid();
  return { schemaVersion: RETAINED_RECORD_SCHEMA_VERSION, table, sequence, eventId: id, clinicId, row };
}

// Manifest record rules for one retained class (passed to verifyManifest as checkRecord).
export function retainedRecordProblems(record, { clinicId, table }) {
  const problems = [];
  if (!plainObject(record) || Object.keys(record).some((key) => !RETAINED_RECORD_FIELDS.includes(key)) ||
    record.schemaVersion !== RETAINED_RECORD_SCHEMA_VERSION || !plainObject(record.row)) {
    problems.push("record_not_allowlisted");
  } else if (record.table !== table) {
    problems.push("class_mismatch");
  } else {
    // #56: the current column set, or the pre-hop set a record archived before #56 was written with.
    const keys = Object.keys(record.row);
    const matches = (columns) => columns && keys.length === columns.length && keys.every((key) => columns.includes(key));
    if (!matches(RETAINED_COLUMNS[table]) && !matches(LEGACY_RETAINED_COLUMNS[table])) problems.push("record_not_allowlisted");
    else if (record.eventId !== record.row[RETAINED_ID_COLUMN[table]]) problems.push("event_identity_mismatch");
  }
  if (!plainObject(record) || record.clinicId !== clinicId) problems.push("clinic_mismatch");
  return problems;
}

// Bounded, contiguous batches of one retained table. Stops at the first row that cannot be archived and reports it.
export function planRetainedBatches(rows, { policy, clinicId, table, archiveClass }) {
  const batches = [];
  let current = null;
  let previous = null;
  let halted = null;
  for (const raw of rows) {
    const sequence = raw?.seq;
    if (previous !== null && sequence !== previous + 1) throw archiveError("ARCHIVE_SOURCE_GAP");
    previous = sequence;
    let record;
    try {
      record = projectRetainedRow(table, raw, { clinicId });
    } catch {
      halted = { code: "ARCHIVE_EVENT_INVALID", sequence: Number.isSafeInteger(sequence) ? sequence : null };
      break;
    }
    const size = Buffer.byteLength(canonicalJson(record), "utf8");
    if (!current || current.records.length >= policy.batching.maxEvents || current.bytes + size > policy.batching.maxBytes) {
      current = { archiveClass, records: [], bytes: 0 };
      batches.push(current);
    }
    current.records.push(record);
    current.bytes += size;
  }
  return { batches: batches.map(({ records }) => ({ archiveClass, records })), halted };
}

// "POLICY_RETENTION_REQUIRED" when any of these tables (the ones that have rows) has no COMPLIANCE class with at
// least its minimum retention in the policy; otherwise null. validatePolicy already refuses a weaker retained class.
export function retainedPolicyRefusal(policy, tablesWithRows) {
  for (const table of tablesWithRows) {
    const entry = retainedEntry(table);
    if (!entry) continue;
    const cls = policy.classes[entry.archiveClass];
    if (!cls || cls.retention.mode !== "COMPLIANCE" || cls.retention.days < minRetentionDays(entry.minYears)) return "POLICY_RETENTION_REQUIRED";
  }
  return null;
}
