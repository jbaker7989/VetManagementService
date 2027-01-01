// #141 DB-08 table registry (round 9, K2). Every authority table, with its primary key, its copy order, whether it is
// append-only and the hash-chain verifier it has, plus the column mapping between the SQLite and PostgreSQL shapes.
// scripts/migrate-sqlite-to-pg.js copies and verifies exactly these tables, in this order, and refuses a SQLite source
// that holds any other table, so no table is ever skipped silently. A new authority table must be added here (with
// copy and verify tests) in the same change that adds it to the adapters.
//
// Canonical rows use the PostgreSQL column names, with JSON documents parsed and integer columns as numbers. The same
// data read from either database gives the same canonical row, so per-table checksums can be compared directly.
import { AGENT_HOP_COLUMNS, agentMessageHash, GENESIS_HASH } from "../agentMessages.js";
import { controlledLogHash } from "../controlledSubstances.js";

// meta key written only by the migration tool (progress and source identity); never copied or checksummed.
export const MIGRATION_META_KEY = "sqlite_migration";
// *_schema_version meta keys describe each database's own schema; the tool compares them instead of copying them.
export const isSchemaVersionKey = (key) => typeof key === "string" && /_schema_version$/.test(key);
const toolOwnedMeta = (row) => row.key === MIGRATION_META_KEY || row.key === "write_probe" || isSchemaVersionKey(row.key);

const parse = (text) => JSON.parse(text);
const number = (value) => (value === null || value === undefined ? null : Number(value));

function define({ name, primaryKey, order = primaryKey, appendOnly = false, chain = null, columns, json = [], integers = [], bytes = [], bools = [],
  sqliteSelect = "*", sqliteOrder = order, fromSqlite = null, skip = null, upsert = false, pageLimit = Infinity }) {
  const base = (row, convertJson) => Object.fromEntries(columns.map((column) => {
    const value = row[column];
    if (integers.includes(column)) return [column, number(value)];
    // Binary columns (SQLite BLOB, PostgreSQL bytea) use PostgreSQL's hex text form: identical canonical text from
    // either database, and accepted as-is when inserted into a bytea column.
    if (bytes.includes(column)) return [column, value === null || value === undefined ? null : `\\x${Buffer.from(value).toString("hex")}`];
    // Booleans: SQLite stores 0/1, PostgreSQL true/false.
    if (bools.includes(column)) return [column, value === null || value === undefined ? null : Boolean(Number(value))];
    if (json.includes(column)) return [column, convertJson(value)];
    return [column, value ?? null];
  }));
  return Object.freeze({
    name, primaryKey: Object.freeze(primaryKey), order: Object.freeze(order), appendOnly, chain,
    columns: Object.freeze(columns), json: Object.freeze(json), integers: Object.freeze(integers),
    sqliteSelect, sqliteOrder: Object.freeze(sqliteOrder), upsert, pageLimit,
    // Rows the tool owns or compares separately (meta) are left out of copy, counts and checksums on both sides.
    skip: skip ?? (() => false),
    fromSqlite: fromSqlite ? (row) => base(fromSqlite(row), (value) => value) : (row) => base(row, (value) => (value === null ? null : parse(value))),
    fromPg: (row) => base(row, (value) => value),
  });
}

export const AUTHORITY_TABLES = Object.freeze([
  define({ name: "audit_events", primaryKey: ["sequence"], appendOnly: true, chain: "audit",
    columns: ["sequence", "event_id", "request_id", "action", "fingerprint", "data"], json: ["data"], integers: ["sequence"],
    fromSqlite: (row) => ({ ...row, data: parse(row.event) }) }),
  define({ name: "revisions", primaryKey: ["seq"], appendOnly: true,
    columns: ["seq", "revision_id", "kind", "collection", "record_id", "event_id", "data"], json: ["data"], integers: ["seq"],
    fromSqlite: (row) => ({ ...row, data: { entry: parse(row.entry) } }) }),
  // patient_id and status are PostgreSQL index columns derived from the document, exactly as the adapter writes them.
  define({ name: "records", primaryKey: ["collection", "id"],
    columns: ["collection", "id", "position", "patient_id", "status", "data"], json: ["data"], integers: ["position"],
    fromSqlite: (row) => {
      const data = parse(row.data);
      return { ...row, patient_id: data?.patientId ?? null, status: data?.status ?? null, data };
    } }),
  define({ name: "requests", primaryKey: ["request_id"],
    columns: ["request_id", "fingerprint", "event_id", "created_at", "data"], json: ["data"],
    fromSqlite: (row) => ({ ...row, data: { result: parse(row.result) } }) }),
  define({ name: "leases", primaryKey: ["kind", "lease_key"],
    columns: ["kind", "lease_key", "owner", "fence", "expires_at", "state"], integers: ["fence", "expires_at"] }),
  define({ name: "legacy_import_rows", primaryKey: ["row_key"],
    columns: ["row_key", "payload_hash", "event_id", "batch_id", "source_ref", "imported_at"] }),
  define({ name: "agent_messages", primaryKey: ["seq"], appendOnly: true, chain: "agent_messages",
    columns: ["seq", "message_id", "conversation_id", "run_id", "from_agent", "to_agent", "kind", "content", "initiator", "created_at", "event_id", "prev_hash", "hash",
      ...AGENT_HOP_COLUMNS],
    json: ["initiator"], integers: ["seq", "depth"] }),
  define({ name: "agent_conversations", primaryKey: ["conversation_id"],
    columns: ["conversation_id", "run_id", "from_agent", "to_agent", "patient_id", "visit_id", "initiator", "outcome", "started_at", "last_seq"],
    json: ["initiator"], integers: ["last_seq"] }),
  define({ name: "controlled_substance_log", primaryKey: ["seq"], appendOnly: true, chain: "controlled_substance_log",
    columns: ["seq", "entry_id", "visit_id", "patient_id", "drug_name", "fda_reference", "schedule", "quantity", "units", "prescribed_by",
      "dea_registration", "prescribed_at", "approved_by", "event_id", "prev_hash", "hash"], integers: ["seq"] }),
  // SQLite orders flags by rowid; PostgreSQL keeps that order in position.
  define({ name: "catalog_flags", primaryKey: ["id"], order: ["position"], appendOnly: true, sqliteSelect: "rowid AS position, *", sqliteOrder: ["rowid"],
    columns: ["position", "id", "catalog_version", "patient_id", "visit_id", "medication_index", "cfr", "change", "confidence", "prescribed_by", "created_at"],
    integers: ["position", "medication_index"] }),
  define({ name: "catalog_flag_acks", primaryKey: ["flag_id", "actor_id"], appendOnly: true, columns: ["flag_id", "actor_id", "created_at"] }),
  // Last, so the copied store is only complete once everything else is. clinic_id is bound first, separately.
  // #140 (round 9 integration): snapshots, archive checkpoints and the alerts outbox. None is append-only.
  // Each main rendition can be 4 MiB before conversion to canonical hex for the copy and checksum.
  define({ name: "photo_blobs", primaryKey: ["clinic_id", "sha256"], pageLimit: 4,
    columns: ["clinic_id", "sha256", "bytes", "size", "mime_type", "width", "height"], bytes: ["bytes"], integers: ["size", "width", "height"] }),
  define({ name: "photo_attachments", primaryKey: ["clinic_id", "id"],
    columns: ["clinic_id", "id", "patient_id", "visit_id", "main_hash", "thumbnail_hash", "added_by", "added_at", "added_event_id"] }),
  define({ name: "active_photo_attachments", primaryKey: ["clinic_id", "id"], columns: ["clinic_id", "id"] }),
  define({ name: "snapshots", primaryKey: ["id"],
    columns: ["id", "created_at", "trigger", "patients", "visits", "clinic_id", "sha256", "quarantined", "body"],
    integers: ["patients", "visits"], bools: ["quarantined"], bytes: ["body"] }),
  define({ name: "archive_checkpoints", primaryKey: ["scope", "clinic_id"],
    columns: ["scope", "clinic_id", "state", "pending_body", "pending_sha256", "updated_at"], json: ["state"], bytes: ["pending_body"] }),
  define({ name: "alerts", primaryKey: ["seq"],
    columns: ["seq", "alert", "severity", "clinic_id", "at", "details", "delivery", "attempts", "last_attempt_at"],
    json: ["details"], integers: ["seq", "attempts"] }),
  // #139 (round 9 integration): durable session and workflow state, keyed by id and copied in insertion order.
  ...["oidc_states", "staff_sessions", "chat_sessions", "pending_intakes", "pending_approvals", "proposal_outcomes", "agent_jobs", "agent_rerun_receipts", "chat_transcripts"].map((name) =>
    define({ name, primaryKey: ["id"], order: ["seq"],
      columns: ["id", "seq", "owner", "data", "expires_at"], json: ["data"], integers: ["seq", "expires_at"] })),
  define({ name: "rate_windows", primaryKey: ["key"],
    columns: ["key", "count", "reset_at", "expires_at"], integers: ["count", "reset_at", "expires_at"] }),
  // #138 roster and versioned reference data. Versions are copied before their child rows and the pointer. The catalog
  // tables are immutable (CATALOG_IMMUTABLE_TABLES), but appendOnly marks only the #135 append-only logs.
  define({ name: "veterinarians", primaryKey: ["id"], order: ["position"],
    columns: ["id", "position", "clinic_id", "name", "specialty", "staff_id", "dea_registration", "dea_expires_at", "active", "revision", "created_at", "updated_at"],
    integers: ["position", "revision"], bools: ["active"] }),
  define({ name: "catalog_versions", primaryKey: ["catalog_version"],
    columns: ["catalog_version", "manifest_hash", "manifest", "artifacts", "diff", "content_meta", "drug_count", "loaded_at"],
    json: ["manifest", "artifacts", "diff", "content_meta"], integers: ["drug_count"] }),
  define({ name: "catalog_drugs", primaryKey: ["catalog_version", "cfr"], order: ["catalog_version", "position"],
    columns: ["catalog_version", "position", "cfr", "data"], json: ["data"], integers: ["position"] }),
  define({ name: "dea_controlled_names", primaryKey: ["catalog_version", "name"], order: ["catalog_version", "position"],
    columns: ["catalog_version", "position", "name", "schedule", "citation", "kind", "data"], json: ["data"], integers: ["position"] }),
  ...["extra_label_drugs", "name_exclusions"].map((name) => define({ name, primaryKey: ["catalog_version", "name"], order: ["catalog_version", "position"],
    columns: ["catalog_version", "position", "name"], integers: ["position"] })),
  define({ name: "catalog_activations", primaryKey: ["seq"],
    columns: ["seq", "catalog_version", "previous_version", "activated_at", "activated_by", "event_id"], integers: ["seq"] }),
  define({ name: "catalog_active", primaryKey: ["id"], columns: ["id", "catalog_version", "activated_at", "activated_by", "seq"], integers: ["id", "seq"] }),
  define({ name: "meta", primaryKey: ["key"], columns: ["key", "value"], skip: toolOwnedMeta, upsert: true }),
]);

export const registryEntry = (name) => AUTHORITY_TABLES.find((entry) => entry.name === name) ?? null;

// Source tables the registry does not know. SQLite's own tables (sqlite_sequence, sqlite_stat*) are not authority data.
export const unknownTables = (names) => names.filter((name) => !name.startsWith("sqlite_") && !registryEntry(name));

export const canonicalFromSqlite = (entry, row) => entry.fromSqlite(row);
export const canonicalFromPg = (entry, row) => entry.fromPg(row);

// Incremental verifiers over canonical rows in order. result(): { ok, count } or { ok: false, count, brokenAt, reason }.
export function chainVerifier(kind) {
  let count = 0;
  let broken = null;
  let previous = kind === "audit" ? 0 : GENESIS_HASH;
  const check = {
    audit(row) {
      if (row.sequence !== previous + 1) return "sequence gap";
      const event = row.data ?? {};
      if (event.eventId !== row.event_id || event.requestId !== row.request_id || event.action !== row.action) return "event body does not match its columns";
      previous = row.sequence;
      return null;
    },
    agent_messages(row) {
      if (row.prev_hash !== previous) return "previous hash does not match";
      const hash = agentMessageHash(previous, { messageId: row.message_id, conversationId: row.conversation_id, runId: row.run_id, fromAgent: row.from_agent,
        toAgent: row.to_agent, kind: row.kind, content: row.content, initiator: row.initiator, createdAt: row.created_at, eventId: row.event_id,
        parentMessageId: row.parent_message_id ?? null, depth: row.depth ?? null });
      if (hash !== row.hash) return "row hash does not match its content";
      previous = row.hash;
      return null;
    },
    controlled_substance_log(row) {
      if (row.prev_hash !== previous) return "previous hash does not match";
      if (controlledLogHash(previous, row) !== row.hash) return "row hash does not match its content";
      previous = row.hash;
      return null;
    },
  }[kind];
  if (!check) throw new TypeError("Unknown chain");
  return {
    add(row) {
      count++;
      if (broken) return;
      const reason = check(row);
      if (reason) broken = { brokenAt: row.seq ?? row.sequence, reason };
    },
    result: () => (broken ? { ok: false, count, ...broken } : { ok: true, count }),
    // The hash of the last row (null for an empty log); compared with PostgreSQL's chain_heads.
    get lastHash() { return kind === "audit" || count === 0 ? null : previous; },
  };
}
