// Default authority adapter: one Node 24 node:sqlite database file per clinic volume.
// WAL journal + synchronous=FULL make each COMMIT durable; BEGIN IMMEDIATE takes the
// write lock up front so concurrent processes (web server, MCP server, recovery CLI)
// serialize instead of losing updates; busy_timeout is finite so a stuck writer surfaces
// as a retryable STORAGE_BUSY error. One in-process queue keeps a transaction's async
// work from interleaving with other statements on the shared connection.

import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import { assertTransactionPort, boundedIds, validateLockRequest, STATE_TABLES, stateTable, statsFields, statsOf } from "./authorityPort.js";
import { isBusy, isSqliteError, StorageError, storageBusy, storageUnavailable, storageWriteFailed } from "./errors.js";
import { agentHop } from "../agentMessages.js";
import { photoAttachmentOf, photoBlobOf } from "./patientPhotos.js";

export const AUTHORITY_FILE = "vetscribe.sqlite";
// Written after the first successful import. If the database later disappears while this marker
// exists, the store fails closed instead of silently re-importing stale compatibility JSON.
export const AUTHORITY_MARKER = ".storage-authority";
export const STORAGE_SCHEMA_VERSION = 1;
export const BUSY_TIMEOUT_MS = 5000;
const MAX_EVENT_PAGE = 10000;

// #138: immutable catalog tables (no UPDATE or DELETE once loaded).
const CATALOG_APPEND_ONLY = ["catalog_versions", "catalog_drugs", "dea_controlled_names", "extra_label_drugs", "name_exclusions", "catalog_activations"];

// #56 MA-14: an authority created before hop columns existed gains them in place (additive and nullable; rows already
// written keep null and their stored hashes). Runs inside the schema transaction, so it is all or nothing.
function upgradeAgentMessages(db) {
  const columns = new Set(db.prepare("PRAGMA table_info(agent_messages)").all().map((column) => column.name));
  if (!columns.has("parent_message_id")) db.exec("ALTER TABLE agent_messages ADD COLUMN parent_message_id TEXT");
  if (!columns.has("depth")) db.exec("ALTER TABLE agent_messages ADD COLUMN depth INTEGER");
  // agent_message_schema_version stays 1: the change is additive, and PostgreSQL migration 008 adds the same columns
  // (a version bump would make scripts/migrate-sqlite-to-pg.js refuse every target as older).
}


const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS clinic_id_no_update BEFORE UPDATE ON meta
  WHEN OLD.key = 'clinic_id' AND (NEW.key != OLD.key OR NEW.value != OLD.value)
  BEGIN SELECT RAISE(ABORT, 'clinic binding is write-once'); END;
CREATE TRIGGER IF NOT EXISTS clinic_id_same_value BEFORE UPDATE ON meta
  WHEN OLD.key = 'clinic_id' AND NEW.key = OLD.key AND NEW.value = OLD.value
  BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER IF NOT EXISTS clinic_id_no_delete BEFORE DELETE ON meta
  WHEN OLD.key = 'clinic_id'
  BEGIN SELECT RAISE(ABORT, 'clinic binding is write-once'); END;
CREATE TRIGGER IF NOT EXISTS clinic_id_no_replace BEFORE INSERT ON meta
  WHEN NEW.key = 'clinic_id' AND EXISTS (SELECT 1 FROM meta WHERE key = 'clinic_id' AND value != NEW.value)
  BEGIN SELECT RAISE(ABORT, 'clinic binding is write-once'); END;
CREATE TABLE IF NOT EXISTS records (
  collection TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (collection, id));
CREATE INDEX IF NOT EXISTS records_order ON records (collection, position);
CREATE TABLE IF NOT EXISTS revisions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, revision_id TEXT NOT NULL, kind TEXT NOT NULL,
  collection TEXT, record_id TEXT, event_id TEXT, entry TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS revisions_id ON revisions (revision_id);
CREATE INDEX IF NOT EXISTS revisions_record ON revisions (collection, record_id, seq);
CREATE TABLE IF NOT EXISTS audit_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, request_id TEXT NOT NULL,
  action TEXT NOT NULL, fingerprint TEXT NOT NULL, event TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS audit_events_request ON audit_events (request_id, action);
CREATE TABLE IF NOT EXISTS catalog_flags (
  id TEXT PRIMARY KEY, catalog_version TEXT NOT NULL, patient_id TEXT NOT NULL, visit_id TEXT NOT NULL,
  medication_index INTEGER NOT NULL, cfr TEXT NOT NULL, change TEXT NOT NULL, confidence TEXT NOT NULL,
  prescribed_by TEXT, created_at TEXT NOT NULL,
  UNIQUE(catalog_version, visit_id, medication_index, cfr));
CREATE TABLE IF NOT EXISTS catalog_flag_acks (
  flag_id TEXT NOT NULL REFERENCES catalog_flags(id), actor_id TEXT NOT NULL, created_at TEXT NOT NULL,
  UNIQUE(flag_id, actor_id));
CREATE TRIGGER IF NOT EXISTS catalog_flags_no_update BEFORE UPDATE ON catalog_flags
  BEGIN SELECT RAISE(ABORT, 'catalog flags are append-only'); END;
CREATE TRIGGER IF NOT EXISTS catalog_flags_no_delete BEFORE DELETE ON catalog_flags
  BEGIN SELECT RAISE(ABORT, 'catalog flags are append-only'); END;
CREATE TRIGGER IF NOT EXISTS catalog_flag_acks_no_update BEFORE UPDATE ON catalog_flag_acks
  BEGIN SELECT RAISE(ABORT, 'catalog acknowledgements are append-only'); END;
CREATE TRIGGER IF NOT EXISTS catalog_flag_acks_no_delete BEFORE DELETE ON catalog_flag_acks
  BEGIN SELECT RAISE(ABORT, 'catalog acknowledgements are append-only'); END;
CREATE TABLE IF NOT EXISTS requests (
  request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT NOT NULL, event_id TEXT NOT NULL, created_at TEXT NOT NULL);
-- #17 additive lease/claim table (lease_schema_version 1): liveness and exclusive ownership only, no payloads.
CREATE TABLE IF NOT EXISTS leases (
  kind TEXT NOT NULL, lease_key TEXT NOT NULL, owner TEXT NOT NULL, fence INTEGER NOT NULL,
  expires_at INTEGER NOT NULL, state TEXT NOT NULL, PRIMARY KEY (kind, lease_key));
CREATE INDEX IF NOT EXISTS leases_expiry ON leases (kind, state, expires_at);
INSERT OR IGNORE INTO meta (key, value) VALUES ('lease_schema_version', '1');
-- #21 additive legacy history import ledger (legacy_import_schema_version 1): row identity and payload
-- hash only, never payloads. Written in the SAME transaction as the imported event it names.
CREATE TABLE IF NOT EXISTS legacy_import_rows (
  row_key TEXT PRIMARY KEY, payload_hash TEXT NOT NULL, event_id TEXT NOT NULL UNIQUE, batch_id TEXT NOT NULL,
  source_ref TEXT NOT NULL, imported_at TEXT NOT NULL);
INSERT OR IGNORE INTO meta (key, value) VALUES ('legacy_import_schema_version', '1');
-- Additive agent-to-agent message log (agent_message_schema_version 1): the full text each agent sent another,
-- hash-chained (hash covers prev_hash + the canonical message) and, like audit_events, never updated or deleted.
CREATE TABLE IF NOT EXISTS agent_messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT NOT NULL UNIQUE, conversation_id TEXT NOT NULL,
  run_id TEXT, from_agent TEXT NOT NULL, to_agent TEXT NOT NULL, kind TEXT NOT NULL, content TEXT NOT NULL,
  initiator TEXT NOT NULL, created_at TEXT NOT NULL, event_id TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL UNIQUE,
  parent_message_id TEXT, depth INTEGER);
CREATE INDEX IF NOT EXISTS agent_messages_conversation ON agent_messages (conversation_id, seq);
INSERT OR IGNORE INTO meta (key, value) VALUES ('agent_message_schema_version', '1');
-- Mutable derived index; the permanent agent_messages table stays append-only.
CREATE TABLE IF NOT EXISTS agent_conversations (
  conversation_id TEXT PRIMARY KEY, run_id TEXT, from_agent TEXT NOT NULL, to_agent TEXT NOT NULL,
  patient_id TEXT, visit_id TEXT, initiator TEXT NOT NULL, outcome TEXT NOT NULL,
  started_at TEXT NOT NULL, last_seq INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS agent_conversations_started ON agent_conversations (started_at DESC, conversation_id DESC);
CREATE TRIGGER IF NOT EXISTS agent_messages_no_update BEFORE UPDATE ON agent_messages
  BEGIN SELECT RAISE(ABORT, 'agent messages are append-only'); END;
CREATE TRIGGER IF NOT EXISTS agent_messages_no_delete BEFORE DELETE ON agent_messages
  BEGIN SELECT RAISE(ABORT, 'agent messages are append-only'); END;
-- #51 controlled-substance log (K4, controlled_substance_schema_version 1): one row per scheduled medication entry in an
-- approved change, written in the same transaction as the visit. Hash-chained like agent_messages; never updated or deleted.
CREATE TABLE IF NOT EXISTS controlled_substance_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, entry_id TEXT NOT NULL UNIQUE, visit_id TEXT NOT NULL, patient_id TEXT NOT NULL,
  drug_name TEXT NOT NULL, fda_reference TEXT, schedule TEXT NOT NULL, quantity REAL NOT NULL, units TEXT NOT NULL,
  prescribed_by TEXT NOT NULL, dea_registration TEXT NOT NULL, prescribed_at TEXT NOT NULL, approved_by TEXT NOT NULL,
  event_id TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL UNIQUE);
INSERT OR IGNORE INTO meta (key, value) VALUES ('controlled_substance_schema_version', '1');
CREATE TRIGGER IF NOT EXISTS controlled_substance_log_no_update BEFORE UPDATE ON controlled_substance_log
  BEGIN SELECT RAISE(ABORT, 'controlled substance log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS controlled_substance_log_no_delete BEFORE DELETE ON controlled_substance_log
  BEGIN SELECT RAISE(ABORT, 'controlled substance log is append-only'); END;
-- #140 DB-07: point-in-time snapshots (gzip JSON body + SHA-256 of the stored bytes), the audit archive journal per lane
-- scope, and the archive alerts outbox. None is append-only: snapshots are pruned (#80) and alert delivery state changes.
CREATE TABLE IF NOT EXISTS snapshots (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, trigger TEXT NOT NULL, patients INTEGER NOT NULL, visits INTEGER NOT NULL,
  clinic_id TEXT, sha256 TEXT NOT NULL, quarantined INTEGER NOT NULL DEFAULT 0, body BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS archive_checkpoints (
  scope TEXT NOT NULL, clinic_id TEXT NOT NULL, state TEXT, pending_body BLOB, pending_sha256 TEXT, updated_at TEXT NOT NULL,
  PRIMARY KEY (scope, clinic_id));
CREATE TABLE IF NOT EXISTS alerts (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, alert TEXT NOT NULL, severity TEXT NOT NULL, clinic_id TEXT NOT NULL, at TEXT NOT NULL,
  details TEXT NOT NULL, delivery TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_attempt_at TEXT);
CREATE INDEX IF NOT EXISTS alerts_delivery ON alerts (delivery, seq);
INSERT OR IGNORE INTO meta (key, value) VALUES ('operational_state_schema_version', '1');
CREATE TRIGGER IF NOT EXISTS audit_events_no_update BEFORE UPDATE ON audit_events
  BEGIN SELECT RAISE(ABORT, 'audit events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_events_no_delete BEFORE DELETE ON audit_events
  BEGIN SELECT RAISE(ABORT, 'audit events are append-only'); END;
-- #139 durable session and workflow state (durable_state_schema_version 1, K5). Mutable and short-lived: every row
-- has expires_at (ms epoch) and the expiry sweep removes it. seq keeps insertion order. OIDC states and staff sessions
-- are keyed by a SHA-256 of their secret; OIDC nonces and verifiers are sealed under the state (lib/staffOidc.js).
${STATE_TABLES.map((table) => `CREATE TABLE IF NOT EXISTS ${table} (
  id TEXT PRIMARY KEY, seq INTEGER NOT NULL, owner TEXT, data TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ${table}_owner ON ${table} (owner, seq);
CREATE INDEX IF NOT EXISTS ${table}_expiry ON ${table} (expires_at);`).join("\n")}
CREATE TABLE IF NOT EXISTS rate_windows (
  key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS rate_windows_expiry ON rate_windows (expires_at);
INSERT OR IGNORE INTO meta (key, value) VALUES ('durable_state_schema_version', '1');
-- #138 DB-05 roster and versioned reference data (roster_catalog_schema_version 1). Veterinarians are never deleted
-- (deactivate instead) and keep their id. Catalog versions and their child rows are immutable once loaded; the active
-- pointer is one row that moves, and every activation appends a catalog_activations row.
CREATE TABLE IF NOT EXISTS veterinarians (
  id TEXT PRIMARY KEY, position INTEGER NOT NULL UNIQUE, clinic_id TEXT, name TEXT NOT NULL, specialty TEXT, staff_id TEXT UNIQUE,
  dea_registration TEXT, dea_expires_at TEXT, active INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, CHECK ((dea_registration IS NULL) = (dea_expires_at IS NULL)));
CREATE TRIGGER IF NOT EXISTS veterinarians_no_delete BEFORE DELETE ON veterinarians
  BEGIN SELECT RAISE(ABORT, 'veterinarians cannot be deleted; deactivate instead'); END;
CREATE TRIGGER IF NOT EXISTS veterinarians_id_immutable BEFORE UPDATE OF id ON veterinarians WHEN NEW.id != OLD.id
  BEGIN SELECT RAISE(ABORT, 'veterinarian id is immutable'); END;
CREATE TABLE IF NOT EXISTS catalog_versions (
  catalog_version TEXT PRIMARY KEY, manifest_hash TEXT NOT NULL, manifest TEXT NOT NULL, artifacts TEXT NOT NULL, diff TEXT,
  content_meta TEXT NOT NULL, drug_count INTEGER NOT NULL, loaded_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS catalog_drugs (
  catalog_version TEXT NOT NULL REFERENCES catalog_versions(catalog_version), position INTEGER NOT NULL, cfr TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (catalog_version, cfr), UNIQUE (catalog_version, position));
CREATE TABLE IF NOT EXISTS dea_controlled_names (
  catalog_version TEXT NOT NULL REFERENCES catalog_versions(catalog_version), position INTEGER NOT NULL, name TEXT NOT NULL,
  schedule TEXT NOT NULL, citation TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (catalog_version, name), UNIQUE (catalog_version, position));
${["extra_label_drugs", "name_exclusions"].map((table) => `CREATE TABLE IF NOT EXISTS ${table} (
  catalog_version TEXT NOT NULL REFERENCES catalog_versions(catalog_version), position INTEGER NOT NULL, name TEXT NOT NULL,
  PRIMARY KEY (catalog_version, name), UNIQUE (catalog_version, position));`).join("\n")}
CREATE TABLE IF NOT EXISTS catalog_active (
  id INTEGER PRIMARY KEY CHECK (id = 1), catalog_version TEXT NOT NULL REFERENCES catalog_versions(catalog_version),
  activated_at TEXT NOT NULL, activated_by TEXT NOT NULL, seq INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS catalog_active_no_delete BEFORE DELETE ON catalog_active
  BEGIN SELECT RAISE(ABORT, 'the active catalog pointer cannot be deleted'); END;
CREATE TABLE IF NOT EXISTS catalog_activations (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, catalog_version TEXT NOT NULL REFERENCES catalog_versions(catalog_version),
  previous_version TEXT, activated_at TEXT NOT NULL, activated_by TEXT NOT NULL, event_id TEXT);
${CATALOG_APPEND_ONLY.map((table) => `CREATE TRIGGER IF NOT EXISTS ${table}_no_update BEFORE UPDATE ON ${table}
  BEGIN SELECT RAISE(ABORT, '${table} is append-only'); END;
CREATE TRIGGER IF NOT EXISTS ${table}_no_delete BEFORE DELETE ON ${table}
  BEGIN SELECT RAISE(ABORT, '${table} is append-only'); END;`).join("\n")}
INSERT OR IGNORE INTO meta (key, value) VALUES ('roster_catalog_schema_version', '1');

CREATE TABLE IF NOT EXISTS photo_blobs (
  clinic_id TEXT NOT NULL, sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  bytes BLOB NOT NULL CHECK (typeof(bytes) = 'blob'),
  size INTEGER NOT NULL CHECK (size BETWEEN 1 AND 4194304 AND size = length(bytes)),
  mime_type TEXT NOT NULL CHECK (mime_type = 'image/webp'),
  width INTEGER NOT NULL CHECK (width BETWEEN 1 AND 2560), height INTEGER NOT NULL CHECK (height BETWEEN 1 AND 2560),
  PRIMARY KEY (clinic_id, sha256));
CREATE TABLE IF NOT EXISTS photo_attachments (
  clinic_id TEXT NOT NULL, id TEXT NOT NULL, patient_id TEXT NOT NULL, visit_id TEXT,
  main_hash TEXT NOT NULL, thumbnail_hash TEXT NOT NULL, added_by TEXT NOT NULL, added_at TEXT NOT NULL,
  added_event_id TEXT NOT NULL UNIQUE REFERENCES audit_events (event_id),
  PRIMARY KEY (clinic_id, id),
  FOREIGN KEY (clinic_id, main_hash) REFERENCES photo_blobs (clinic_id, sha256),
  FOREIGN KEY (clinic_id, thumbnail_hash) REFERENCES photo_blobs (clinic_id, sha256));
CREATE INDEX IF NOT EXISTS photo_attachments_patient ON photo_attachments (clinic_id, patient_id);
CREATE INDEX IF NOT EXISTS photo_attachments_visit ON photo_attachments (clinic_id, visit_id);
CREATE TABLE IF NOT EXISTS active_photo_attachments (
  clinic_id TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (clinic_id, id),
  FOREIGN KEY (clinic_id, id) REFERENCES photo_attachments (clinic_id, id));
${[["photo_blobs", "sha256"], ["photo_attachments", "id"]].map(([table, key]) => `
CREATE TRIGGER IF NOT EXISTS ${table}_no_update BEFORE UPDATE ON ${table}
  BEGIN SELECT RAISE(ABORT, '${table} is immutable'); END;
CREATE TRIGGER IF NOT EXISTS ${table}_no_delete BEFORE DELETE ON ${table}
  BEGIN SELECT RAISE(ABORT, '${table} is immutable'); END;
CREATE TRIGGER IF NOT EXISTS ${table}_no_replace BEFORE INSERT ON ${table}
  WHEN EXISTS (SELECT 1 FROM ${table} WHERE clinic_id = NEW.clinic_id AND ${key} = NEW.${key})
  BEGIN SELECT RAISE(ABORT, '${table} is immutable'); END;`).join("\n")}
CREATE TRIGGER IF NOT EXISTS photo_attachments_event_no_replace BEFORE INSERT ON photo_attachments
  WHEN EXISTS (SELECT 1 FROM photo_attachments WHERE added_event_id = NEW.added_event_id)
  BEGIN SELECT RAISE(ABORT, 'photo_attachments is immutable'); END;
`;

// #138 row mappers (SQLite stores booleans as 0/1 and JSON as text).
const veterinarianOf = (row) => row ? {
  id: row.id, clinicId: row.clinic_id ?? null, name: row.name, specialty: row.specialty ?? null, staffId: row.staff_id ?? null,
  deaRegistration: row.dea_registration ?? null, deaExpiresAt: row.dea_expires_at ?? null, active: Boolean(Number(row.active)),
  revision: Number(row.revision), createdAt: row.created_at, updatedAt: row.updated_at,
} : null;
const catalogVersionOf = (row) => row ? {
  catalogVersion: row.catalog_version, manifestHash: row.manifest_hash, manifest: JSON.parse(row.manifest), artifacts: JSON.parse(row.artifacts),
  diff: row.diff === null ? null : JSON.parse(row.diff), contentMeta: JSON.parse(row.content_meta), drugCount: Number(row.drug_count), loadedAt: row.loaded_at,
} : null;

// All values are bound parameters. Conversation kind filters match any constituent message.
function agentWhere(filters, source) {
  const sql = ['1=1']; const args = [];
  for (const [key, column] of [['patientId', 'c.patient_id'], ['visitId', 'c.visit_id'], ['conversationId', `${source}.conversation_id`]]) {
    if (filters[key] !== undefined) { sql.push(`${column} = ?`); args.push(filters[key]); }
  }
  if (filters.agent) { sql.push(`(${source}.from_agent = ? OR ${source}.to_agent = ?)`); args.push(filters.agent, filters.agent); }
  if (filters.kind) {
    sql.push(source === 'm' ? 'm.kind = ?' : 'EXISTS (SELECT 1 FROM agent_messages k WHERE k.conversation_id=c.conversation_id AND k.kind=?)');
    args.push(filters.kind);
  }
  const date = source === 'm' ? 'm.created_at' : 'c.started_at';
  if (filters.from) { sql.push(`${date} >= ?`); args.push(filters.from); }
  if (filters.to) { sql.push(`${date} <= ?`); args.push(filters.to); }
  return { sql, args };
}

const snapshotOf = (row) => ({
  id: row.id, createdAt: row.created_at, trigger: row.trigger, patients: Number(row.patients), visits: Number(row.visits),
  clinicId: row.clinic_id ?? null, sha256: row.sha256, quarantined: Boolean(row.quarantined),
});
const alertOf = (row) => ({
  seq: Number(row.seq), alert: row.alert, severity: row.severity, clinicId: row.clinic_id, at: row.at,
  details: typeof row.details === "string" ? JSON.parse(row.details) : row.details, delivery: row.delivery,
  attempts: Number(row.attempts), lastAttemptAt: row.last_attempt_at ?? null,
});

// #140 acquireLock on SQLite: a fenced lease row. Taken only when absent, released or expired; the fence increments
// on every take, so a holder that missed its heartbeat (and was taken over) can never renew or release the new lease.
export const LOCK_KIND = "exclusive-lock";
function createLeaseLock(write, writeClaim, held) {
  return async function acquireLock(name, options) {
    const { ttlMs } = validateLockRequest(name, options);
    const owner = crypto.randomUUID();
    const fence = await writeClaim(async (t) => {
      const lease = await t.getLease(LOCK_KIND, name);
      if (lease && lease.state === "held" && lease.expiresAt > Date.now()) return null;
      const next = (lease?.fence ?? 0) + 1;
      await t.putLease({ kind: LOCK_KIND, key: name, owner, fence: next, expiresAt: Date.now() + ttlMs, state: "held" });
      return next;
    });
    if (fence === null) return null;
    let timer = null;
    const mine = (lease) => lease && lease.owner === owner && lease.fence === fence && lease.state === "held";
    async function refresh(t) {
      const lease = await t.getLease(LOCK_KIND, name);
      if (!mine(lease)) return false;
      // An expired lease is still ours until another caller takes it over (the fence would have moved).
      await t.putLease({ ...lease, expiresAt: Date.now() + ttlMs });
      return true;
    }
    const handle = {
      fence,
      lost: false,
      async renew() {
        if (handle.lost) return false;
        try {
          const ok = await write(refresh);
          if (!ok) { handle.lost = true; clearInterval(timer); }
          return ok;
        } catch {
          return !handle.lost; // transient (busy): keep trying on the next heartbeat; expiry decides
        }
      },
      async release() {
        clearInterval(timer);
        held.delete(handle);
        if (handle.released) return;
        handle.released = true;
        if (handle.lost) return;
        handle.lost = true;
        await write(async (t) => {
          const lease = await t.getLease(LOCK_KIND, name);
          if (mine(lease)) await t.putLease({ ...lease, expiresAt: 0, state: "released" });
        });
      },
    };
    // #309: every write refreshes this lease before it commits, unless the write's own work changed the lease row
    // (a renewal, a release or an explicit expiry), which then commits as written.
    async function beginRefresh(t) {
      const before = await t.getLease(LOCK_KIND, name);
      return async () => {
        const lease = await t.getLease(LOCK_KIND, name);
        if (!mine(lease) || lease.expiresAt !== before?.expiresAt) return false;
        return refresh(t);
      };
    }
    Object.defineProperty(handle, "released", { value: false, writable: true, enumerable: false });
    timer = setInterval(() => { handle.renew().catch(() => {}); }, Math.max(250, Math.floor(ttlMs / 3)));
    timer.unref();
    held.set(handle, beginRefresh);
    return handle;
  };
}
const stateRow = (row) => row ? { id: row.id, owner: row.owner, data: JSON.parse(row.data), expiresAt: Number(row.expires_at) } : null;
// #342/#343: the single-host SQLite authority has no PostgreSQL reader activation.
const agentHopWritesReady = async () => true;

function createTx(db) {
  const statements = new Map();
  const stmt = (sql) => {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
    return statements.get(sql);
  };
  const parseEvent = (row) => row && { ...JSON.parse(row.event), sequence: Number(row.sequence) };
  const tx = {
    agentHopWritesReady,
    // #178 HA-02 (K2): one host by design, so the host clock decides.
    async now() { return Date.now(); },
    async listRecords(collection) {
      return stmt("SELECT data FROM records WHERE collection = ? ORDER BY position").all(collection).map((row) => JSON.parse(row.data));
    },
    async getRecord(collection, id) {
      const row = stmt("SELECT data FROM records WHERE collection = ? AND id = ?").get(collection, id);
      return row ? JSON.parse(row.data) : null;
    },
    async putRecord(collection, record) {
      const data = JSON.stringify(record);
      const updated = stmt("UPDATE records SET data = ? WHERE collection = ? AND id = ?").run(data, collection, record.id);
      if (updated.changes) return;
      const { next } = stmt("SELECT coalesce(max(position), 0) + 1 AS next FROM records WHERE collection = ?").get(collection);
      stmt("INSERT INTO records (collection, id, position, data) VALUES (?, ?, ?, ?)").run(collection, record.id, next, data);
    },
    async deleteRecord(collection, id) {
      stmt("DELETE FROM records WHERE collection = ? AND id = ?").run(collection, id);
    },
    async replaceCollection(collection, records) {
      stmt("DELETE FROM records WHERE collection = ?").run(collection);
      records.forEach((record, index) => {
        stmt("INSERT INTO records (collection, id, position, data) VALUES (?, ?, ?, ?)").run(collection, record.id, index + 1, JSON.stringify(record));
      });
    },
    async insertRevision({ revisionId, kind, collection = null, recordId = null, eventId = null, entry }) {
      const result = stmt("INSERT INTO revisions (revision_id, kind, collection, record_id, event_id, entry) VALUES (?, ?, ?, ?, ?, ?)")
        .run(revisionId, kind, collection, recordId, eventId, JSON.stringify(entry));
      return Number(result.lastInsertRowid);
    },
    async findRevision(revisionId, kinds) {
      return (await tx.listRevisions({ kinds })).find((revision) => revision.revisionId === revisionId) ?? null;
    },
    async listRevisions({ kinds, afterSeq = 0 } = {}) {
      return stmt("SELECT seq, revision_id, kind, entry FROM revisions WHERE seq > ? ORDER BY seq").all(afterSeq)
        .filter((row) => !kinds || kinds.includes(row.kind))
        .map((row) => ({ seq: Number(row.seq), revisionId: row.revision_id, kind: row.kind, entry: JSON.parse(row.entry) }));
    },
    // #196: one record's revisions of the given kind in seq order, one bounded page from the revisions_record index.
    async listRecordRevisions({ collection, recordId, kind, afterSeq = 0, limit = MAX_EVENT_PAGE }) {
      return stmt("SELECT seq, revision_id, kind, entry FROM revisions WHERE collection = ? AND record_id = ? AND kind = ? AND seq > ? ORDER BY seq LIMIT ?")
        .all(collection, recordId, kind, afterSeq, Math.min(Math.max(1, limit), MAX_EVENT_PAGE))
        .map((row) => ({ seq: Number(row.seq), revisionId: row.revision_id, kind: row.kind, entry: JSON.parse(row.entry) }));
    },
    async maxRevisionSeq() {
      return Number(stmt("SELECT coalesce(max(seq), 0) AS seq FROM revisions").get().seq);
    },
    async latestRevisionSeq(collection, recordId) {
      // #151: the record's own revisions and whole-state restores (no collection or record id); each half uses revisions_record.
      return Number(stmt(`SELECT coalesce(max(seq), 0) AS seq FROM (
        SELECT max(seq) AS seq FROM revisions WHERE collection = ? AND record_id = ?
        UNION ALL SELECT max(seq) FROM revisions WHERE collection IS NULL AND record_id IS NULL AND kind = 'restore')`).get(collection, recordId).seq);
    },
    async insertEvent(event, fingerprint) {
      const result = stmt("INSERT INTO audit_events (event_id, request_id, action, fingerprint, event) VALUES (?, ?, ?, ?, ?)")
        .run(event.eventId, event.requestId, event.action, fingerprint, JSON.stringify(event));
      return { ...event, sequence: Number(result.lastInsertRowid) };
    },
    async findEventByRequest(requestId, action) {
      const row = stmt("SELECT sequence, fingerprint, event FROM audit_events WHERE request_id = ? AND action = ? ORDER BY sequence LIMIT 1").get(requestId, action);
      return row ? { fingerprint: row.fingerprint, event: parseEvent(row) } : null;
    },
    async getEvent(eventId) {
      return parseEvent(stmt("SELECT sequence, event FROM audit_events WHERE event_id = ?").get(eventId));
    },
    // Ascending (default): sequence > afterSequence. Descending (#37): afterSequence < sequence <= throughSequence,
    // newest first. Both walk the INTEGER PRIMARY KEY index and are bounded by MAX_EVENT_PAGE.
    async listEvents({ afterSequence = 0, throughSequence, order = "asc", limit = 1000, action, requestId } = {}) {
      const bounded = Math.min(Math.max(1, limit), MAX_EVENT_PAGE);
      if (order === "desc") {
        return stmt(`SELECT sequence, event FROM audit_events WHERE sequence > ? AND sequence <= ?
          AND (? IS NULL OR action = ?) AND (? IS NULL OR request_id = ?) ORDER BY sequence DESC LIMIT ?`)
          .all(afterSequence, throughSequence, action ?? null, action ?? null, requestId ?? null, requestId ?? null, bounded).map(parseEvent);
      }
      return stmt(`SELECT sequence, event FROM audit_events WHERE sequence > ?
        AND (? IS NULL OR action = ?) AND (? IS NULL OR request_id = ?) ORDER BY sequence LIMIT ?`)
        .all(afterSequence, action ?? null, action ?? null, requestId ?? null, requestId ?? null, bounded).map(parseEvent);
    },
    async eventStats() {
      const row = stmt("SELECT count(*) AS count, coalesce(max(sequence), 0) AS last FROM audit_events").get();
      return { eventCount: Number(row.count), lastSequence: Number(row.last) };
    },
    async getRequest(requestId) {
      const row = stmt("SELECT fingerprint, result, event_id FROM requests WHERE request_id = ?").get(requestId);
      return row ? { fingerprint: row.fingerprint, result: JSON.parse(row.result), eventId: row.event_id } : null;
    },
    async putRequest({ requestId, fingerprint, result, eventId, createdAt }) {
      stmt("INSERT INTO requests (request_id, fingerprint, result, event_id, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(requestId, fingerprint, JSON.stringify(result), eventId, createdAt);
    },
    async getLease(kind, key) {
      const row = stmt("SELECT owner, fence, expires_at, state FROM leases WHERE kind = ? AND lease_key = ?").get(kind, key);
      return row ? { kind, key, owner: row.owner, fence: Number(row.fence), expiresAt: Number(row.expires_at), state: row.state } : null;
    },
    async putLease({ kind, key, owner, fence, expiresAt, state }) {
      stmt(`INSERT INTO leases (kind, lease_key, owner, fence, expires_at, state) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(kind, lease_key) DO UPDATE SET owner = excluded.owner, fence = excluded.fence,
        expires_at = excluded.expires_at, state = excluded.state`).run(kind, key, owner, fence, expiresAt, state);
    },
    async listLeases({ kind, state, expiresAtOrBefore, limit = 100 }) {
      return stmt("SELECT lease_key FROM leases WHERE kind = ? AND state = ? AND expires_at <= ? ORDER BY expires_at, lease_key LIMIT ?")
        .all(kind, state, expiresAtOrBefore, Math.min(Math.max(1, limit), 1000)).map((row) => row.lease_key);
    },
    // #21 legacy history import ledger
    async getImportRow(rowKey) {
      const row = stmt("SELECT payload_hash, event_id FROM legacy_import_rows WHERE row_key = ?").get(rowKey);
      return row ? { payloadHash: row.payload_hash, eventId: row.event_id } : null;
    },
    async putImportRow({ rowKey, payloadHash, eventId, batchId, sourceRef, importedAt }) {
      stmt("INSERT INTO legacy_import_rows (row_key, payload_hash, event_id, batch_id, source_ref, imported_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(rowKey, payloadHash, eventId, batchId, sourceRef, importedAt);
    },
    async importRowCount() {
      return Number(stmt("SELECT count(*) AS n FROM legacy_import_rows").get().n);
    },
    // Agent-to-agent message log (append-only; see SCHEMA).
    async insertAgentMessage(row) {
      const result = stmt(`INSERT INTO agent_messages (message_id, conversation_id, run_id, from_agent, to_agent, kind, content,
        initiator, created_at, event_id, prev_hash, hash, parent_message_id, depth) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(row.messageId, row.conversationId, row.runId ?? null, row.fromAgent, row.toAgent, row.kind, row.content,
          JSON.stringify(row.initiator), row.createdAt, row.eventId, row.prevHash, row.hash, row.parentMessageId ?? null, row.depth ?? null);
      return Number(result.lastInsertRowid);
    },
    async lastAgentMessageHash() {
      return stmt("SELECT hash FROM agent_messages ORDER BY seq DESC LIMIT 1").get()?.hash ?? null;
    },
    async agentConversationContext(runId) {
      if (!runId) return {};
      const start = (await tx.findEventByRequest(runId, "workflow.run_start"))?.event;
      const consultation = start?.causationId ? await tx.getEvent(start.causationId) : null;
      if (consultation?.action !== "rx_consultation" || consultation.target?.type !== "visit") return {};
      const visitId = consultation.target.id;
      return { visitId, patientId: (await tx.getRecord("visits", visitId))?.patientId ?? null };
    },
    async upsertAgentConversation(row) {
      stmt(`INSERT INTO agent_conversations (conversation_id, run_id, from_agent, to_agent, patient_id, visit_id,
        initiator, outcome, started_at, last_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(conversation_id) DO UPDATE SET outcome=excluded.outcome, last_seq=excluded.last_seq`)
        .run(row.conversationId, row.runId ?? null, row.fromAgent, row.toAgent, row.patientId, row.visitId,
          JSON.stringify(row.initiator), row.outcome, row.startedAt, row.lastSeq);
    },
    async agentConversationsNeedRebuild() {
      return !stmt("SELECT 1 FROM agent_conversations LIMIT 1").get() && !!stmt("SELECT 1 FROM agent_messages LIMIT 1").get();
    },
    async listAgentConversations({ filters = {}, before, limit = 1000 } = {}) {
      const { sql, args } = agentWhere(filters, 'c');
      if (before) { sql.push('(c.started_at < ? OR (c.started_at = ? AND c.conversation_id < ?))'); args.push(before.startedAt, before.startedAt, before.conversationId); }
      return stmt(`SELECT c.* FROM agent_conversations c WHERE ${sql.join(' AND ')} ORDER BY c.started_at DESC, c.conversation_id DESC LIMIT ?`)
        .all(...args, Math.min(Math.max(1, limit), MAX_EVENT_PAGE)).map(row => ({
          conversationId: row.conversation_id, runId: row.run_id, fromAgent: row.from_agent, toAgent: row.to_agent,
          patientId: row.patient_id, visitId: row.visit_id, initiator: JSON.parse(row.initiator), outcome: row.outcome,
          startedAt: row.started_at, lastSeq: Number(row.last_seq),
        }));
    },
    async listAgentMessages({ conversationId, afterSeq = 0, limit = 1000 } = {}) {
      return stmt(`SELECT * FROM agent_messages WHERE seq > ? AND (? IS NULL OR conversation_id = ?) ORDER BY seq LIMIT ?`)
        .all(afterSeq, conversationId ?? null, conversationId ?? null, Math.min(Math.max(1, limit), MAX_EVENT_PAGE))
        .map((row) => ({
          seq: Number(row.seq), messageId: row.message_id, conversationId: row.conversation_id, runId: row.run_id,
          fromAgent: row.from_agent, toAgent: row.to_agent, kind: row.kind, content: row.content,
          initiator: JSON.parse(row.initiator), createdAt: row.created_at, eventId: row.event_id, prevHash: row.prev_hash, hash: row.hash,
          ...agentHop(row),
        }));
    },
    async listFilteredAgentMessages({ conversationId, filters = {}, afterSeq = 0, limit = 1000 } = {}) {
      const { sql, args } = agentWhere({ ...filters, ...(conversationId ? { conversationId } : {}) }, 'm');
      sql.push('m.seq > ?'); args.push(afterSeq);
      return stmt(`SELECT m.* FROM agent_messages m LEFT JOIN agent_conversations c ON c.conversation_id=m.conversation_id
        WHERE ${sql.join(' AND ')} ORDER BY m.seq LIMIT ?`)
        .all(...args, Math.min(Math.max(1, limit), MAX_EVENT_PAGE))
        .map((row) => ({
          seq: Number(row.seq), messageId: row.message_id, conversationId: row.conversation_id, runId: row.run_id,
          fromAgent: row.from_agent, toAgent: row.to_agent, kind: row.kind, content: row.content,
          initiator: JSON.parse(row.initiator), createdAt: row.created_at, eventId: row.event_id, prevHash: row.prev_hash, hash: row.hash,
          ...agentHop(row),
        }));
    },
    // #51 controlled-substance log (append-only; see SCHEMA).
    async insertControlledSubstance(row) {
      const result = stmt(`INSERT INTO controlled_substance_log (entry_id, visit_id, patient_id, drug_name, fda_reference, schedule,
        quantity, units, prescribed_by, dea_registration, prescribed_at, approved_by, event_id, prev_hash, hash)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(row.entry_id, row.visit_id, row.patient_id, row.drug_name, row.fda_reference ?? null, row.schedule, row.quantity, row.units,
          row.prescribed_by, row.dea_registration, row.prescribed_at, row.approved_by, row.event_id, row.prev_hash, row.hash);
      return Number(result.lastInsertRowid);
    },
    async lastControlledSubstanceHash() {
      return stmt("SELECT hash FROM controlled_substance_log ORDER BY seq DESC LIMIT 1").get()?.hash ?? null;
    },
    // #196: the rows with these entry ids (unique index), in seq order; at most MAX_ID_LOOKUP ids per call.
    async findControlledSubstances(entryIds) {
      const ids = boundedIds(entryIds);
      if (!ids.length) return [];
      return stmt(`SELECT * FROM controlled_substance_log WHERE entry_id IN (${ids.map(() => "?").join(",")}) ORDER BY seq`).all(...ids)
        .map((row) => ({ ...row, seq: Number(row.seq), quantity: Number(row.quantity) }));
    },
    // Rows in seq order; prescribedFrom/prescribedBefore bound prescribed_at as ISO strings (inclusive, exclusive).
    async listControlledSubstances({ afterSeq = 0, limit = MAX_EVENT_PAGE, prescribedFrom = null, prescribedBefore = null } = {}) {
      return stmt(`SELECT * FROM controlled_substance_log WHERE seq > ? AND (? IS NULL OR prescribed_at >= ?)
        AND (? IS NULL OR prescribed_at < ?) ORDER BY seq LIMIT ?`)
        .all(afterSeq, prescribedFrom, prescribedFrom, prescribedBefore, prescribedBefore, Math.min(Math.max(1, limit), MAX_EVENT_PAGE + 1))
        .map((row) => ({ ...row, seq: Number(row.seq), quantity: Number(row.quantity) }));
    },
    async insertCatalogFlag(row) {
      stmt(`INSERT INTO catalog_flags (id,catalog_version,patient_id,visit_id,medication_index,cfr,change,confidence,prescribed_by,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(row.id,row.catalogVersion,row.patientId,row.visitId,row.medicationIndex,row.cfr,row.change,row.confidence,row.prescribedBy,row.createdAt);
    },
    async listCatalogFlags() {
      return stmt("SELECT * FROM catalog_flags ORDER BY created_at DESC, rowid").all().map(row => ({
        id: row.id, catalogVersion: row.catalog_version, patientId: row.patient_id, visitId: row.visit_id,
        medicationIndex: row.medication_index, cfr: row.cfr, change: row.change, confidence: row.confidence,
        prescribedBy: row.prescribed_by, createdAt: row.created_at,
      }));
    },
    async hasCatalogFlagAck(flagId, actorId) {
      return !!stmt("SELECT 1 FROM catalog_flag_acks WHERE flag_id=? AND actor_id=?").get(flagId,actorId);
    },
    async insertCatalogFlagAck({ flagId, actorId, createdAt }) {
      stmt("INSERT INTO catalog_flag_acks (flag_id,actor_id,created_at) VALUES (?,?,?)").run(flagId,actorId,createdAt);
    },
    async getMeta(key) {
      return stmt("SELECT value FROM meta WHERE key = ?").get(key)?.value ?? null;
    },
    async setMeta(key, value) {
      stmt("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(value));
    },
    // #140 snapshots: listing never reads bodies.
    async insertSnapshot({ id, createdAt, trigger, patients, visits, clinicId = null, sha256, body }) {
      stmt("INSERT INTO snapshots (id, created_at, trigger, patients, visits, clinic_id, sha256, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, createdAt, trigger, patients, visits, clinicId, sha256, body);
    },
    async listSnapshots() {
      return stmt("SELECT id, created_at, trigger, patients, visits, clinic_id, sha256, quarantined FROM snapshots ORDER BY id").all().map(snapshotOf);
    },
    async getSnapshot(id) {
      const row = stmt("SELECT * FROM snapshots WHERE id = ?").get(id);
      return row ? { ...snapshotOf(row), body: Buffer.from(row.body) } : null;
    },
    async deleteSnapshot(id) {
      stmt("DELETE FROM snapshots WHERE id = ?").run(id);
    },
    async quarantineSnapshot(id) {
      stmt("UPDATE snapshots SET quarantined = 1 WHERE id = ?").run(id);
    },
    async insertPhotoBlob(clinicId, { sha256, bytes, size, mimeType, width, height }) {
      // SQLite writers hold BEGIN IMMEDIATE, so this check and insert cannot race another writer.
      if (stmt("SELECT 1 FROM photo_blobs WHERE clinic_id = ? AND sha256 = ?").get(clinicId, sha256)) return false;
      stmt("INSERT INTO photo_blobs (clinic_id, sha256, bytes, size, mime_type, width, height) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(clinicId, sha256, bytes, size, mimeType, width, height);
      return true;
    },
    async getPhotoBlob(clinicId, sha256) {
      const row = stmt("SELECT * FROM photo_blobs WHERE clinic_id = ? AND sha256 = ?").get(clinicId, sha256);
      return row ? photoBlobOf(row) : null;
    },
    async insertPhotoAttachment(clinicId, { id, patientId, visitId, mainHash, thumbnailHash, addedBy, addedAt, addedEventId }) {
      stmt(`INSERT INTO photo_attachments (clinic_id, id, patient_id, visit_id, main_hash, thumbnail_hash, added_by, added_at, added_event_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(clinicId, id, patientId, visitId, mainHash, thumbnailHash, addedBy, addedAt, addedEventId);
    },
    async setPhotoAttachmentActive(clinicId, id, active) {
      if (active) stmt("INSERT INTO active_photo_attachments (clinic_id, id) VALUES (?, ?) ON CONFLICT DO NOTHING").run(clinicId, id);
      else stmt("DELETE FROM active_photo_attachments WHERE clinic_id = ? AND id = ?").run(clinicId, id);
    },
    async getPhotoAttachment(clinicId, id, { includeDetached = false } = {}) {
      const row = stmt(`SELECT p.* FROM photo_attachments p WHERE p.clinic_id = ? AND p.id = ? AND (? OR EXISTS
        (SELECT 1 FROM active_photo_attachments a WHERE a.clinic_id = p.clinic_id AND a.id = p.id))`).get(clinicId, id, Number(includeDetached));
      return row ? photoAttachmentOf(row) : null;
    },
    async listPhotoAttachments(clinicId, { patientId = null, visitId = null } = {}) {
      return stmt(`SELECT p.* FROM active_photo_attachments a JOIN photo_attachments p USING (clinic_id, id)
        WHERE p.clinic_id = ? ${patientId === null ? "" : "AND p.patient_id = ?"} ${visitId === null ? "" : "AND p.visit_id = ?"}
        ORDER BY p.id`).all(clinicId, ...[patientId, visitId].filter((id) => id !== null)).map(photoAttachmentOf);
    },
    async getArchiveCheckpoint(scope, clinicId) {
      const row = stmt("SELECT state, pending_body, pending_sha256 FROM archive_checkpoints WHERE scope = ? AND clinic_id = ?").get(scope, clinicId);
      if (!row) return null;
      return { state: row.state === null ? null : JSON.parse(row.state), pendingBody: row.pending_body ? Buffer.from(row.pending_body) : null, pendingSha256: row.pending_sha256 ?? null };
    },
    async putArchiveCheckpoint({ scope, clinicId, state, updatedAt }) {
      stmt(`INSERT INTO archive_checkpoints (scope, clinic_id, state, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(scope, clinic_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`).run(scope, clinicId, JSON.stringify(state), updatedAt);
    },
    async putArchivePendingBody({ scope, clinicId, body, sha256, updatedAt }) {
      stmt(`INSERT INTO archive_checkpoints (scope, clinic_id, state, pending_body, pending_sha256, updated_at) VALUES (?, ?, NULL, ?, ?, ?)
        ON CONFLICT(scope, clinic_id) DO UPDATE SET pending_body = excluded.pending_body, pending_sha256 = excluded.pending_sha256,
        updated_at = excluded.updated_at`).run(scope, clinicId, body ?? null, sha256 ?? null, updatedAt);
    },
    async insertAlert({ alert, severity, clinicId, at, details, delivery }) {
      const result = stmt("INSERT INTO alerts (alert, severity, clinic_id, at, details, delivery) VALUES (?, ?, ?, ?, ?, ?)")
        .run(alert, severity, clinicId, at, JSON.stringify(details ?? {}), delivery);
      return Number(result.lastInsertRowid);
    },
    async listAlerts({ delivery = null, limit = 1000 } = {}) {
      return stmt("SELECT * FROM alerts WHERE (? IS NULL OR delivery = ?) ORDER BY seq LIMIT ?")
        .all(delivery, delivery, Math.min(Math.max(1, limit), MAX_EVENT_PAGE)).map(alertOf);
    },
    async updateAlertDelivery(seq, { delivery, attempts, lastAttemptAt = null }) {
      stmt("UPDATE alerts SET delivery = ?, attempts = ?, last_attempt_at = ? WHERE seq = ?").run(delivery, attempts, lastAttemptAt, seq);
    },
    // #138 roster (no delete operation exists) and the versioned catalog (see authorityPort.js).
    async listVeterinarians() {
      return stmt("SELECT * FROM veterinarians ORDER BY position").all().map(veterinarianOf);
    },
    async getVeterinarian(id) {
      return veterinarianOf(stmt("SELECT * FROM veterinarians WHERE id = ?").get(id));
    },
    async insertVeterinarian(row) {
      stmt(`INSERT INTO veterinarians (id, position, clinic_id, name, specialty, staff_id, dea_registration, dea_expires_at, active, revision, created_at, updated_at)
        VALUES (?, (SELECT coalesce(max(position), 0) + 1 FROM veterinarians), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(row.id, row.clinicId ?? null, row.name, row.specialty ?? null, row.staffId ?? null, row.deaRegistration ?? null, row.deaExpiresAt ?? null,
          row.active === false ? 0 : 1, row.revision, row.createdAt, row.updatedAt);
    },
    async updateVeterinarian(row, { expectedRevision }) {
      return stmt(`UPDATE veterinarians SET name = ?, specialty = ?, staff_id = ?, dea_registration = ?, dea_expires_at = ?, active = ?, revision = ?, updated_at = ?
        WHERE id = ? AND revision = ?`).run(row.name, row.specialty ?? null, row.staffId ?? null, row.deaRegistration ?? null, row.deaExpiresAt ?? null,
        row.active === false ? 0 : 1, row.revision, row.updatedAt, row.id, expectedRevision).changes > 0;
    },
    async getCatalogVersion(catalogVersion) {
      return catalogVersionOf(stmt("SELECT * FROM catalog_versions WHERE catalog_version = ?").get(catalogVersion));
    },
    async listCatalogVersions() {
      return stmt("SELECT * FROM catalog_versions ORDER BY catalog_version").all().map(catalogVersionOf);
    },
    async insertCatalogVersion({ catalogVersion, manifestHash, manifest, artifacts, diff = null, contentMeta, loadedAt, drugs, controlledNames, extraLabel, exclusions }) {
      stmt(`INSERT INTO catalog_versions (catalog_version, manifest_hash, manifest, artifacts, diff, content_meta, drug_count, loaded_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(catalogVersion, manifestHash, JSON.stringify(manifest), JSON.stringify(artifacts),
        diff === null ? null : JSON.stringify(diff), JSON.stringify(contentMeta), drugs.length, loadedAt);
      drugs.forEach((drug, index) => stmt("INSERT INTO catalog_drugs (catalog_version, position, cfr, data) VALUES (?, ?, ?, ?)").run(catalogVersion, index + 1, drug.cfr, JSON.stringify(drug)));
      controlledNames.forEach((entry, index) => stmt(`INSERT INTO dea_controlled_names (catalog_version, position, name, schedule, citation, kind, data)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(catalogVersion, index + 1, entry.name, entry.schedule, entry.citation, entry.kind, JSON.stringify(entry)));
      extraLabel.forEach((name, index) => stmt("INSERT INTO extra_label_drugs (catalog_version, position, name) VALUES (?, ?, ?)").run(catalogVersion, index + 1, name));
      exclusions.forEach((name, index) => stmt("INSERT INTO name_exclusions (catalog_version, position, name) VALUES (?, ?, ?)").run(catalogVersion, index + 1, name));
    },
    async getCatalogContent(catalogVersion) {
      if (!stmt("SELECT 1 FROM catalog_versions WHERE catalog_version = ?").get(catalogVersion)) return null;
      return {
        drugs: stmt("SELECT data FROM catalog_drugs WHERE catalog_version = ? ORDER BY position").all(catalogVersion).map((row) => JSON.parse(row.data)),
        controlledNames: stmt("SELECT data FROM dea_controlled_names WHERE catalog_version = ? ORDER BY position").all(catalogVersion).map((row) => JSON.parse(row.data)),
        extraLabel: stmt("SELECT name FROM extra_label_drugs WHERE catalog_version = ? ORDER BY position").all(catalogVersion).map((row) => row.name),
        exclusions: stmt("SELECT name FROM name_exclusions WHERE catalog_version = ? ORDER BY position").all(catalogVersion).map((row) => row.name),
      };
    },
    async getActiveCatalog() {
      const row = stmt("SELECT * FROM catalog_active WHERE id = 1").get();
      return row ? { catalogVersion: row.catalog_version, activatedAt: row.activated_at, activatedBy: row.activated_by, seq: Number(row.seq) } : null;
    },
    async setActiveCatalog({ catalogVersion, activatedAt, activatedBy, previousVersion = null, eventId = null }) {
      // SQLite does not enforce the foreign key here (foreign_keys is off), so the adapter checks it.
      if (!stmt("SELECT 1 FROM catalog_versions WHERE catalog_version = ?").get(catalogVersion)) throw new Error("Unknown catalog version");
      const seq = Number(stmt(`INSERT INTO catalog_activations (catalog_version, previous_version, activated_at, activated_by, event_id)
        VALUES (?, ?, ?, ?, ?)`).run(catalogVersion, previousVersion, activatedAt, activatedBy, eventId).lastInsertRowid);
      stmt(`INSERT INTO catalog_active (id, catalog_version, activated_at, activated_by, seq) VALUES (1, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET catalog_version = excluded.catalog_version, activated_at = excluded.activated_at,
        activated_by = excluded.activated_by, seq = excluded.seq`).run(catalogVersion, activatedAt, activatedBy, seq);
      return seq;
    },
    async listCatalogActivations() {
      return stmt("SELECT * FROM catalog_activations ORDER BY seq").all().map((row) => ({ seq: Number(row.seq), catalogVersion: row.catalog_version,
        previousVersion: row.previous_version ?? null, activatedAt: row.activated_at, activatedBy: row.activated_by, eventId: row.event_id ?? null }));
    },
    async quickCheck() {
      const rows = db.prepare("PRAGMA quick_check").all();
      if (rows.length !== 1 || Object.values(rows[0])[0] !== "ok") throw new Error("Storage integrity check failed");
    },
    // #139 durable state (see authorityPort.js). Table names come only from the STATE_TABLES allowlist.
    async putState(table, { id, owner = null, data, expiresAt }) {
      const name = stateTable(table);
      stmt(`INSERT INTO ${name} (id, seq, owner, data, expires_at) VALUES (?, (SELECT coalesce(max(seq), 0) + 1 FROM ${name}), ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET owner = excluded.owner, data = excluded.data, expires_at = excluded.expires_at`)
        .run(id, owner, JSON.stringify(data), expiresAt);
    },
    async getState(table, id, { now = null } = {}) {
      return stateRow(stmt(`SELECT id, owner, data, expires_at FROM ${stateTable(table)} WHERE id = ? AND (? IS NULL OR expires_at > ?)`).get(id, now, now));
    },
    async updateState(table, id, data) {
      return stmt(`UPDATE ${stateTable(table)} SET data = ? WHERE id = ?`).run(JSON.stringify(data), id).changes > 0;
    },
    async takeState(table, id, { now = null, owner } = {}) {
      const row = await tx.getState(table, id, { now });
      if (!row || (owner !== undefined && row.owner !== owner)) return null;
      stmt(`DELETE FROM ${stateTable(table)} WHERE id = ?`).run(id);
      return row;
    },
    // #261: with afterSeq (a keyset cursor), only rows after it, each with its seq, so a caller can page every row.
    async listState(table, { now = null, owner, limit = MAX_EVENT_PAGE, afterSeq } = {}) {
      const paged = afterSeq !== undefined;
      if (paged && !Number.isSafeInteger(afterSeq)) throw new TypeError("afterSeq must be an integer");
      const rows = stmt(`SELECT id, seq, owner, data, expires_at FROM ${stateTable(table)} WHERE (? IS NULL OR expires_at > ?)
        AND (? = 0 OR owner IS ?) AND seq > ? ORDER BY seq LIMIT ?`).all(now, now, owner === undefined ? 0 : 1, owner ?? null, paged ? afterSeq : -1, Math.min(Math.max(1, limit), MAX_EVENT_PAGE));
      return rows.map((row) => (paged ? { ...stateRow(row), seq: Number(row.seq) } : stateRow(row)));
    },
    async countState(table, { now = null, owner } = {}) {
      return Number(stmt(`SELECT count(*) AS n FROM ${stateTable(table)} WHERE (? IS NULL OR expires_at > ?) AND (? = 0 OR owner IS ?)`)
        .get(now, now, owner === undefined ? 0 : 1, owner ?? null).n);
    },
    // #186: one aggregate over the live rows; field names come only from the STATS_FIELDS allowlist.
    async stateStats(table, { now = null, ...options } = {}) {
      const name = stateTable(table);
      const { groupBy, oldest } = statsFields(options);
      const group = groupBy ? `json_extract(data, '$.${groupBy}')` : "NULL";
      const min = oldest ? `min(CASE WHEN json_type(data, '$.${oldest}') IN ('integer', 'real') THEN json_extract(data, '$.${oldest}') END)` : "NULL";
      const rows = stmt(`SELECT ${group} AS grp, count(*) AS n, ${min} AS oldest FROM ${name} WHERE (? IS NULL OR expires_at > ?) GROUP BY grp`).all(now, now);
      return statsOf(rows, groupBy);
    },
    async deleteState(table, id) {
      stmt(`DELETE FROM ${stateTable(table)} WHERE id = ?`).run(id);
    },
    async takeExpiredState(table, { now, limit = 100 }) {
      const name = stateTable(table);
      const rows = stmt(`SELECT id, owner, data, expires_at FROM ${name} WHERE expires_at <= ? ORDER BY seq LIMIT ?`).all(now, Math.min(Math.max(1, limit), 1000)).map(stateRow);
      for (const row of rows) stmt(`DELETE FROM ${name} WHERE id = ?`).run(row.id);
      return rows;
    },
    async sweepState({ now }) {
      let removed = 0;
      for (const table of [...STATE_TABLES.filter((name) => name !== "pending_approvals"), "rate_windows"]) {
        removed += Number(stmt(`DELETE FROM ${table} WHERE expires_at <= ?`).run(now).changes);
      }
      // #180 HA-04: a session's turn lease row is dead once expired (released rows keep their last deadline); deleting
      // it is safe because a holder is matched by its random owner as well as its fence. Not counted in removed.
      stmt("DELETE FROM leases WHERE kind = 'turn' AND expires_at <= ?").run(now);
      return removed;
    },
    async hitRateWindow({ key, windowMs, now }) {
      const row = stmt(`INSERT INTO rate_windows (key, count, reset_at, expires_at) VALUES (?, 1, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          count = CASE WHEN rate_windows.reset_at <= ? THEN 1 ELSE rate_windows.count + 1 END,
          reset_at = CASE WHEN rate_windows.reset_at <= ? THEN excluded.reset_at ELSE rate_windows.reset_at END,
          expires_at = CASE WHEN rate_windows.reset_at <= ? THEN excluded.expires_at ELSE rate_windows.expires_at END
        RETURNING count, reset_at`).get(key, now + windowMs, now + windowMs, now, now, now);
      return { count: Number(row.count), resetAt: Number(row.reset_at) };
    },
  };
  return assertTransactionPort(tx);
}

// migrate(tx) runs inside the import transaction the first time a database has no completed import.
// loadLegacy() must fully validate input before any database file is created.
// onReady() runs after open (for example, compatibility projection repair); its failure does not fail open.
// The import CLI supplies its own retry deadline for setup and lock claims.
export function createSqliteAuthority({ directory, loadLegacy, migrate, onReady, waitForSetup = true }) {
  const setupBusyTimeoutMs = waitForSetup ? BUSY_TIMEOUT_MS : 0;
  const file = path.join(directory, AUTHORITY_FILE);
  const marker = path.join(directory, AUTHORITY_MARKER);
  let db = null;
  let tx = null;
  let opening = null;
  let queue = Promise.resolve();
  const held = new Map();

  const context = new AsyncLocalStorage();
  const nestedError = () => new Error("Nested authority operations are not supported; reuse the current transaction handle");
  const serialize = (work) => {
    if (context.getStore()?.active) return Promise.reject(nestedError());
    const execute = () => {
      const scope = { active: true, projection: false };
      return context.run(scope, async () => {
        try { return await work(); } finally { scope.active = false; }
      });
    };
    const run = queue.then(execute, execute);
    queue = run.catch(() => {});
    return run;
  };

  // Switching a brand-new database to WAL needs an exclusive lock, and SQLite answers SQLITE_BUSY
  // at once (without the busy handler) while another process is still creating the same file.
  // Retry within the same finite busy timeout instead of failing the open.
  async function configure(handle) {
    handle.exec(`PRAGMA busy_timeout = ${setupBusyTimeoutMs}`);
    const deadline = Date.now() + setupBusyTimeoutMs;
    for (;;) {
      let mode = null;
      try {
        mode = Object.values(handle.prepare("PRAGMA journal_mode = WAL").get())[0];
      } catch (error) {
        if (!isBusy(error) || Date.now() >= deadline) throw error;
      }
      if (mode === "wal") break;
      if (mode !== null && Date.now() >= deadline) throw new Error("Storage could not enable write-ahead logging");
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    handle.exec("PRAGMA synchronous = FULL");
  }

  // A handle is usable only while its callback is running, never after commit or rollback.
  async function runWork(work) {
    let active = true;
    const handle = Object.fromEntries(Object.entries(tx).map(([name, operation]) => [name, async (...args) => {
      if (!active) throw new Error("Transaction is no longer active");
      return await operation(...args);
    }]));
    try { return await work(handle); } finally { active = false; }
  }

  async function beginWrite(handle = db, timeoutMs = BUSY_TIMEOUT_MS) {
    const deadline = Date.now() + timeoutMs;
    // Another connection in this process needs the event loop to finish its transaction.
    handle.exec("PRAGMA busy_timeout = 0");
    try {
      for (;;) {
        try {
          handle.exec("BEGIN IMMEDIATE");
          return;
        } catch (error) {
          if (!isBusy(error) || Date.now() >= deadline) throw error;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      }
    } finally {
      handle.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    }
  }

  async function runWrite(work, hooks = {}, timeoutMs) {
    let began = false;
    let aborted;
    try {
      await beginWrite(db, timeoutMs);
      began = true;
      const keepLeases = held.size > 0;
      const refreshes = [];
      for (const beginRefresh of held.values()) refreshes.push(await beginRefresh(tx));
      if (keepLeases) db.exec("SAVEPOINT write_work");
      let result;
      try {
        result = await runWork(work);
        await hooks.beforeCommit?.();
      } catch (error) {
        if (!keepLeases) throw error;
        aborted = { error };
        db.exec("ROLLBACK TO write_work");
      }
      // The heartbeat shares this connection's queue. Refresh before yielding SQLite's writer lock so another
      // process cannot claim an expired fence between the end of a long transaction and its delayed heartbeat.
      for (const finishRefresh of refreshes) await finishRefresh();
      db.exec("COMMIT");
      began = false;
      if (aborted) throw aborted.error;
      await hooks.afterCommit?.();
      return result;
    } catch (error) {
      if (began) {
        try { db.exec("ROLLBACK"); } catch { /* the connection already rolled back */ }
      }
      if (aborted) error = aborted.error;
      if (error instanceof StorageError || !isSqliteError(error)) throw error;
      throw isBusy(error) ? storageBusy(error) : storageWriteFailed(error);
    }
  }

  async function open() {
    let handle;
    try {
      if (!existsSync(file)) {
        if (existsSync(marker)) throw new Error("Authoritative clinic database is missing after cutover");
        await loadLegacy(); // validate before creating anything; reloaded inside the import below
      }
      handle = new DatabaseSync(file);
      await configure(handle);
      await beginWrite(handle, setupBusyTimeoutMs);
      try {
        handle.exec(SCHEMA);
        upgradeAgentMessages(handle);
        handle.exec("COMMIT");
      } catch (error) {
        handle.exec("ROLLBACK");
        throw error;
      }
      db = handle;
      tx = createTx(db);
      if (await tx.getMeta("migration_completed_at") === null) {
        const legacy = await loadLegacy();
        await runWrite(async (t) => {
          if (await t.getMeta("migration_completed_at") !== null) return; // another process imported first
          await migrate(t, legacy);
          await t.setMeta("storage_schema_version", STORAGE_SCHEMA_VERSION);
          await t.setMeta("migration_completed_at", new Date().toISOString());
        }, {}, setupBusyTimeoutMs);
      }
      if (!existsSync(marker)) await fs.writeFile(marker, `sqlite ${STORAGE_SCHEMA_VERSION}\n`, { mode: 0o600 });
    } catch (error) {
      try { (db ?? handle)?.close(); } catch { /* already closed */ }
      db = null;
      tx = null;
      if (error instanceof StorageError) throw error;
      throw isBusy(error) ? storageBusy(error) : storageUnavailable(error);
    }
    try {
      const scope = context.getStore();
      scope.projection = true;
      try { await onReady?.(); } finally { scope.projection = false; }
    } catch { /* projection repair is best effort; authority is already consistent */ }
  }

  async function write(work, hooks, timeoutMs) {
    await authority.ready();
    return serialize(() => {
      if (!db) throw storageUnavailable();
      return runWrite(work, hooks, timeoutMs);
    });
  }

  const authority = {
    file,
    agentHopWritesReady,
    clockSource: "host", // #178 HA-02 (K2)
    // Opening retries on every call until it succeeds, so repairing legacy input restores readiness.
    ready() {
      if (context.getStore()?.active) return Promise.reject(nestedError());
      if (db) return Promise.resolve();
      opening ??= serialize(() => (db ? undefined : open())).finally(() => { opening = null; });
      return opening;
    },
    async read(work) {
      await authority.ready();
      return serialize(async () => {
        if (!db) throw storageUnavailable();
        db.exec("BEGIN");
        try {
          return await runWork(work);
        } catch (error) {
          if (error instanceof StorageError || !isSqliteError(error)) throw error;
          throw isBusy(error) ? storageBusy(error) : storageUnavailable(error);
        } finally {
          try { db.exec("COMMIT"); } catch { /* read transaction already ended */ }
        }
      });
    },
    async write(work, hooks) {
      return write(work, hooks);
    },
    // Runs inside the open/migration queue slot; used only by onReady during open().
    writeDuringOpen(work) {
      const scope = context.getStore();
      if (!scope?.projection) return Promise.reject(new Error("Opening projection is not active"));
      scope.projection = false; // consume the opening seam before yielding to its callback
      return runWrite(work, {}, setupBusyTimeoutMs);
    },
    async probeWrite() {
      await authority.ready();
      return serialize(async () => {
        try {
          if (waitForSetup) db.exec("BEGIN IMMEDIATE");
          else await beginWrite(db, 0);
          try {
            await tx.setMeta("write_probe", new Date().toISOString());
          } finally {
            db.exec("ROLLBACK");
          }
        } catch (error) {
          throw !waitForSetup && isBusy(error) ? storageBusy(error) : storageUnavailable(error);
        }
      });
    },
    async close() {
      await serialize(() => {
        try { db?.close(); } catch { /* already closed */ }
        db = null;
        tx = null;
      });
    },
  };
  // Held locks are released before the database closes, so no heartbeat reopens a closed authority.
  authority.acquireLock = createLeaseLock(write, (work) => write(work, {}, setupBusyTimeoutMs), held);
  const closeDatabase = authority.close;
  authority.close = async () => {
    for (const handle of [...held.keys()]) await handle.release().catch(() => {});
    await closeDatabase();
  };
  return authority;
}
