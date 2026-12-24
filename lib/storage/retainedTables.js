// #53 MA-11 retained tables (contract K5). These append-only authority tables hold records that must be kept for
// at least `minYears` and are exported, row by row, to their own archive class (lib/archive/retained.js) under
// a COMPLIANCE-mode retention of at least that long. Database triggers block UPDATE and DELETE on them, and no
// code path purges them (test/retention-integration.test.js has the grep guard).
//
// A listed table that does not exist yet (checked against sqlite_master) simply has no rows; that is not an error.
// The archive reads them through openRetainedSource: a READ-ONLY node:sqlite connection that touches only these
// tables and their allowlisted columns, and can never create, write or migrate the clinic authority.
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { archiveError } from "../archive/errors.js";

export const RETAINED_TABLES = Object.freeze([
  { table: "agent_messages", archiveClass: "agent-messages", minYears: 5 },
  { table: "controlled_substance_log", archiveClass: "controlled-substances", minYears: 5 },
]);
for (const entry of RETAINED_TABLES) Object.freeze(entry);

// Every column except seq, which becomes the archive sequence. Hashes are kept so the source chain can be
// re-checked from the archive alone. agent_messages: lib/storage/sqliteAuthority.js; controlled_substance_log: K4.
export const RETAINED_COLUMNS = Object.freeze({
  agent_messages: Object.freeze(["message_id", "conversation_id", "run_id", "from_agent", "to_agent", "kind", "content",
    "initiator", "created_at", "event_id", "prev_hash", "hash"]),
  controlled_substance_log: Object.freeze(["entry_id", "visit_id", "patient_id", "drug_name", "fda_reference", "schedule",
    "quantity", "units", "prescribed_by", "dea_registration", "prescribed_at", "approved_by", "event_id", "prev_hash", "hash"]),
});
// The unique row identity each archived record carries in the manifest's eventId slot.
export const RETAINED_ID_COLUMN = Object.freeze({ agent_messages: "message_id", controlled_substance_log: "entry_id" });
// The time column used to measure how long a row has waited for the archive.
export const RETAINED_TIME_COLUMN = Object.freeze({ agent_messages: "created_at", controlled_substance_log: "prescribed_at" });

// The prev_hash of each retained table's first row (agent_messages: lib/agentMessages.js GENESIS_HASH; K4 tables
// follow the same canonicalisation). verify checks the first archived row against it.
export const RETAINED_GENESIS_HASH = "0".repeat(64);

// Calendar years as days, counting a leap day for every four years started (5 years -> 1827 days), so a
// retention of this many days always reaches the same date `minYears` later.
export const minRetentionDays = (minYears) => minYears * 365 + Math.ceil(minYears / 4);

export const retainedEntry = (table) => RETAINED_TABLES.find((entry) => entry.table === table) ?? null;
export const retainedClassEntry = (archiveClass) => RETAINED_TABLES.find((entry) => entry.archiveClass === archiveClass) ?? null;

// Names of the registry tables that exist in this database.
export function presentRetainedTables(db) {
  const names = RETAINED_TABLES.map(({ table }) => table);
  const rows = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${names.map(() => "?").join(", ")})`).all(...names);
  const present = new Set(rows.map((row) => row.name));
  return names.filter((name) => present.has(name));
}

const MAX_PAGE = 10000;

function knownTable(table) {
  if (!retainedEntry(table)) throw new TypeError("Not a retained table");
  return table;
}

// Read-only reader over the authority file. Never creates the file (a missing authority is unavailable).
export function openRetainedSource({ file }) {
  if (!existsSync(file)) throw archiveError("ARCHIVE_SOURCE_UNAVAILABLE");
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 5000");
  } catch (error) {
    try { db?.close(); } catch { /* not open */ }
    throw archiveError("ARCHIVE_SOURCE_UNAVAILABLE", error);
  }
  const read = (work) => {
    try { return work(); } catch (error) { throw archiveError("ARCHIVE_SOURCE_UNAVAILABLE", error); }
  };
  return {
    // [{ table, archiveClass, minYears, present, rowCount, lastSequence }] in registry order.
    tables() {
      return read(() => {
        const present = presentRetainedTables(db);
        return RETAINED_TABLES.map((entry) => {
          if (!present.includes(entry.table)) return { ...entry, present: false, rowCount: 0, lastSequence: 0 };
          const row = db.prepare(`SELECT count(*) AS n, coalesce(max(seq), 0) AS last FROM ${entry.table}`).get();
          return { ...entry, present: true, rowCount: Number(row.n), lastSequence: Number(row.last) };
        });
      });
    },
    // Rows with seq > afterSeq, ascending, as { seq, ...allowlisted columns }. An absent table has no rows.
    listRows(table, { afterSeq = 0, limit = 1000 } = {}) {
      knownTable(table);
      if (!Number.isSafeInteger(afterSeq) || afterSeq < 0 || !Number.isSafeInteger(limit) || limit < 1) throw new TypeError("Invalid retained row query");
      return read(() => {
        if (!presentRetainedTables(db).includes(table)) return [];
        return db.prepare(`SELECT seq, ${RETAINED_COLUMNS[table].join(", ")} FROM ${table} WHERE seq > ? ORDER BY seq LIMIT ?`)
          .all(afterSeq, Math.min(limit, MAX_PAGE)).map((row) => ({ ...row, seq: Number(row.seq) }));
      });
    },
    close() {
      try { db.close(); } catch { /* already closed */ }
    },
  };
}
