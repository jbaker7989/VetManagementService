// PostgreSQL 16 authority adapter (#135 DB-02, K2). Implements the same async port as sqliteAuthority.js.
//
// Roles: a migrator role owns the schema and runs migratePostgres() as a separate deploy step; the runtime
// pool connects as an unprivileged app role (no DDL; no UPDATE/DELETE/TRUNCATE on append-only tables).
// ready() never runs DDL: it verifies the shipped checksums and the recorded application compatibility floor.
//
// Transactions: writes run at SERIALIZABLE. Their first statement is LOCK TABLE chain_heads IN EXCLUSIVE
// MODE, which takes no snapshot, so every writer (in any process) sees all earlier commits, appends to the
// hash chains in order and allocates contiguous log sequences (max + 1). Serialization failures (40001)
// and deadlocks (40P01) retry the WHOLE callback a bounded number of times, so callbacks must keep
// external side effects outside the transaction. afterCommit never replays the callback.
// Reads run at REPEATABLE READ READ ONLY: one consistent committed snapshot, no writes.
//
// Errors: driver and connection failures become generic StorageErrors (the cause keeps details privately);
// errors thrown by callbacks and hooks pass through unchanged.
import { agentHop } from "../agentMessages.js";
import pg from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { assertTransactionPort, boundedIds, validateLockRequest, STATE_TABLES, stateTable, statsFields, statsOf } from './authorityPort.js';
import { StorageError, storageBusy, storageUnavailable, storageWriteFailed } from './errors.js';
import { applyArchiveReaderGrants } from './archiveReaderGrants.js';
import { photoAttachmentOf, photoBlobOf } from './patientPhotos.js';
import {
  AGENT_HOP_BRIDGE_LOGIN_PREFIX, AGENT_HOP_FLOOR_MIGRATION, AGENT_HOP_READER_SESSION, AGENT_HOP_WRITE_GATE, APP_VERSION, BOOTSTRAP_MIGRATION,
  LEGACY_APP_VERSION, LEGACY_LAST_MIGRATION, MIGRATIONS_DIR,
  compareAppVersions, loadMigrations, matchingPrefix, migrationHeaders, verifyLedger, versionNumber,
} from './migrationCompatibility.js';

export const MIGRATION_COMPATIBILITY_PROTOCOL = 1;
export { AGENT_HOP_READER_SESSION };
const MAX_EVENT_PAGE = 10000;
const RETRYABLE = new Set(['40001', '40P01']);
const BUSY = new Set(['40001', '40P01', '55P03', '57014']); // + lock_not_available, statement timeout
export const APPEND_ONLY_TABLES = Object.freeze(['revisions', 'audit_events', 'agent_messages', 'controlled_substance_log', 'catalog_flags', 'catalog_flag_acks']);
// #138: loaded catalog versions never change (no UPDATE, DELETE or TRUNCATE for the app role)...
export const CATALOG_IMMUTABLE_TABLES = Object.freeze(['catalog_versions', 'catalog_drugs', 'dea_controlled_names', 'extra_label_drugs', 'name_exclusions', 'catalog_activations']);
// ...and the roster and the active pointer are updated but never deleted.
export const NO_DELETE_TABLES = Object.freeze(['veterinarians', 'catalog_active']);

// Schema and role names are interpolated as identifiers, so only plain lower-case names are accepted.
const ident = (value) => {
  if (typeof value !== 'string' || !/^[a-z_][a-z0-9_]{0,62}$/.test(value)) throw new Error('Invalid PostgreSQL identifier');
  return `"${value}"`;
};

let migrationsPromise = null;
function migrations(directory) {
  if (directory !== MIGRATIONS_DIR) return loadMigrations(directory);
  migrationsPromise ??= loadMigrations().catch((error) => { migrationsPromise = null; throw error; });
  return migrationsPromise;
}

const ledger = `SELECT version, checksum,
  to_jsonb(schema_migrations)->>'min_app_version' AS min_app_version,
  to_jsonb(schema_migrations)->>'applied_app_version' AS applied_app_version
  FROM schema_migrations ORDER BY version`;

// Deploy step. Idempotent: an advisory lock serializes concurrent runners, applied versions are skipped
// (their checksum must still match) and grants are re-applied every run. No credentials are created here.
// #142: archiveReaderRole (default vetscribe_archive_reader, skipped if that role does not exist; null disables) gets
// SELECT on the archive-reader allowlist only (lib/storage/archiveReaderGrants.js).
export async function migratePostgres({
  pool, schema = 'vetscribe', appRole = 'vetscribe_app', archiveReaderRole,
  migrationsDir = MIGRATIONS_DIR, appVersion = APP_VERSION,
}) {
  const [schemaName, role] = [ident(schema), ident(appRole)];
  compareAppVersions(appVersion, appVersion);
  const expected = await migrations(migrationsDir);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`vetscribe:migrations:${schema}`]);
    await client.query(`SET LOCAL search_path TO ${schemaName}`);
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied = (await client.query(ledger)).rows;
    if (!matchingPrefix(applied, expected)) throw new Error('PostgreSQL migration checksum mismatch');
    verifyLedger(applied, expected, appVersion, { allowPending: true });
    let hasCompatibility = applied.some(({ version }) => BOOTSTRAP_MIGRATION.test(version));
    for (const migration of expected.slice(applied.length)) {
      const { version, sql, checksum } = migration;
      const historical = versionNumber(version) <= LEGACY_LAST_MIGRATION;
      const { minAppVersion, contract } = historical ? {} : migrationHeaders(sql);
      if (!historical && compareAppVersions(appVersion, minAppVersion) < 0) throw new Error('Migration requires a newer application version');
      await client.query(migration.sql);
      if (BOOTSTRAP_MIGRATION.test(version)) {
        hasCompatibility = true;
        const justApplied = expected.slice(applied.length).filter((entry) => versionNumber(entry.version) < versionNumber(version));
        await client.query(`UPDATE schema_migrations SET min_app_version = $1,
          applied_app_version = CASE WHEN version = ANY($2::text[]) THEN $3 END WHERE min_app_version IS NULL`,
        [LEGACY_APP_VERSION, justApplied.map((entry) => entry.version), appVersion]);
      }
      if (hasCompatibility) {
        await client.query(`INSERT INTO schema_migrations (version, checksum, min_app_version, applied_app_version, contract_release)
          VALUES ($1, $2, $3, $4, $5)`, [version, checksum, minAppVersion ?? LEGACY_APP_VERSION, appVersion, contract?.split(/\s+/, 1)[0] ?? null]);
      } else {
        if (!historical) throw new Error('Compatibility migration must precede new migrations');
        await client.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [version, checksum]);
      }
    }
    await client.query(`GRANT USAGE ON SCHEMA ${schemaName} TO ${role}`);
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${schemaName} TO ${role}`);
    await client.query(`REVOKE INSERT, UPDATE, DELETE ON schema_migrations FROM ${role}`);
    if (expected.some(({ version }) => version === AGENT_HOP_FLOOR_MIGRATION)) {
      await client.query(`REVOKE INSERT, UPDATE, DELETE ON agent_hop_write_gate FROM ${role}`);
    }
    for (const table of APPEND_ONLY_TABLES) await client.query(`REVOKE UPDATE, DELETE, TRUNCATE ON ${ident(table)} FROM ${role}`);
    for (const table of CATALOG_IMMUTABLE_TABLES) await client.query(`REVOKE UPDATE, DELETE, TRUNCATE ON ${ident(table)} FROM ${role}`);
    for (const table of NO_DELETE_TABLES) await client.query(`REVOKE DELETE, TRUNCATE ON ${ident(table)} FROM ${role}`);
    if (expected.some(({ version }) => version === '013-patient-photos.sql')) {
      // Active links can be detached. Immutable renditions and original attribution stay available for recovery.
      await client.query(`REVOKE UPDATE, DELETE, TRUNCATE ON photo_blobs, photo_attachments FROM ${role}`);
      await client.query(`REVOKE UPDATE, TRUNCATE ON active_photo_attachments FROM ${role}`);
    }
    await applyArchiveReaderGrants(client, { schema, role: archiveReaderRole, appRole });
    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection already gone */ }
    throw error;
  } finally {
    client.release();
  }
}

// Bounded retry of serialization failures and deadlocks, with a short jittered backoff.
// #186: onRetry(reason) is told of each retry ("serialization" or "deadlock") for the operational metrics.
const RETRY_REASON = { '40001': 'serialization', '40P01': 'deadlock' };
export async function retryTransaction(work, attempts = 4, wait = delay, onRetry = null) {
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 10) throw new Error('Invalid retry bound');
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (!RETRYABLE.has(error?.code) || attempt >= attempts) throw error;
      try { onRetry?.(RETRY_REASON[error.code]); } catch { /* metrics never change the retry */ }
      await wait(Math.min(100, attempt * 10) + Math.floor(Math.random() * 10));
    }
  }
}

const bounded = (limit, max = MAX_EVENT_PAGE) => Math.min(Math.max(1, limit), max);
const eventOf = (row) => ({ ...row.data, sequence: Number(row.sequence) });
const agentMessageOf = (row) => ({
  seq: Number(row.seq), messageId: row.message_id, conversationId: row.conversation_id, runId: row.run_id,
  fromAgent: row.from_agent, toAgent: row.to_agent, kind: row.kind, content: row.content,
  initiator: row.initiator, createdAt: row.created_at, eventId: row.event_id, prevHash: row.prev_hash, hash: row.hash,
  ...agentHop(row), // #56: present only when set, as on SQLite
});
const stateRow = (row) => row ? { id: row.id, owner: row.owner, data: row.data, expiresAt: Number(row.expires_at) } : null;
const conversationOf = (row) => ({
  conversationId: row.conversation_id, runId: row.run_id, fromAgent: row.from_agent, toAgent: row.to_agent,
  patientId: row.patient_id, visitId: row.visit_id, initiator: row.initiator, outcome: row.outcome,
  startedAt: row.started_at, lastSeq: Number(row.last_seq),
});

// #138 row mappers.
const veterinarianOf = (row) => row ? {
  id: row.id, clinicId: row.clinic_id ?? null, name: row.name, specialty: row.specialty ?? null, staffId: row.staff_id ?? null,
  deaRegistration: row.dea_registration ?? null, deaExpiresAt: row.dea_expires_at ?? null, active: Boolean(row.active),
  revision: Number(row.revision), createdAt: row.created_at, updatedAt: row.updated_at,
} : null;
const catalogVersionOf = (row) => row ? {
  catalogVersion: row.catalog_version, manifestHash: row.manifest_hash, manifest: row.manifest, artifacts: row.artifacts, diff: row.diff ?? null,
  contentMeta: row.content_meta, drugCount: Number(row.drug_count), loadedAt: row.loaded_at,
} : null;

const snapshotOf = (row) => ({
  id: row.id, createdAt: row.created_at, trigger: row.trigger, patients: Number(row.patients), visits: Number(row.visits),
  clinicId: row.clinic_id ?? null, sha256: row.sha256, quarantined: Boolean(row.quarantined),
});
const alertOf = (row) => ({
  seq: Number(row.seq), alert: row.alert, severity: row.severity, clinicId: row.clinic_id, at: row.at, details: row.details,
  delivery: row.delivery, attempts: Number(row.attempts), lastAttemptAt: row.last_attempt_at ?? null,
});

// Positional parameters for the shared agent filters; all values are bound, never interpolated.
function agentWhere(filters, source, args) {
  const sql = ['true'];
  const bind = (value) => { args.push(value); return `$${args.length}`; };
  for (const [key, column] of [['patientId', 'c.patient_id'], ['visitId', 'c.visit_id'], ['conversationId', `${source}.conversation_id`]]) {
    if (filters[key] !== undefined) sql.push(`${column} = ${bind(filters[key])}`);
  }
  if (filters.agent) { const p = bind(filters.agent); sql.push(`(${source}.from_agent = ${p} OR ${source}.to_agent = ${p})`); }
  if (filters.kind) {
    const p = bind(filters.kind);
    sql.push(source === 'm' ? `m.kind = ${p}` : `EXISTS (SELECT 1 FROM agent_messages k WHERE k.conversation_id = c.conversation_id AND k.kind = ${p})`);
  }
  const date = source === 'm' ? 'm.created_at' : 'c.started_at';
  if (filters.from) sql.push(`${date} >= ${bind(filters.from)}`);
  if (filters.to) sql.push(`${date} <= ${bind(filters.to)}`);
  return sql;
}

// #178 HA-02 (K2): the database clock in epoch ms. clock_timestamp() (not now()) so a write reads it after its lock.
export const DATABASE_NOW_SQL = 'SELECT (extract(epoch from clock_timestamp()) * 1000)::bigint AS now';

function createTx(query) {
  const rows = async (sql, args) => (await query(sql, args)).rows;
  const one = async (sql, args) => (await query(sql, args)).rows[0];
  let clock; // read once per handle; every attempt of a retried transaction has a new handle
  const tx = {
    async agentHopWritesReady() {
      return (await one(AGENT_HOP_WRITE_GATE))?.enabled === true;
    },
    async now() {
      clock ??= one(DATABASE_NOW_SQL).then((row) => Number(row.now));
      return await clock;
    },
    async listRecords(collection) {
      return (await rows('SELECT data FROM records WHERE collection = $1 ORDER BY position', [collection])).map((row) => row.data);
    },
    async getRecord(collection, id) {
      return (await one('SELECT data FROM records WHERE collection = $1 AND id = $2', [collection, id]))?.data ?? null;
    },
    async putRecord(collection, record) {
      await query(`INSERT INTO records (collection, id, position, patient_id, status, data)
        VALUES ($1, $2, (SELECT coalesce(max(position), 0) + 1 FROM records WHERE collection = $1), $3, $4, $5)
        ON CONFLICT (collection, id) DO UPDATE SET patient_id = excluded.patient_id, status = excluded.status, data = excluded.data`,
      [collection, record.id, record.patientId ?? null, record.status ?? null, JSON.stringify(record)]);
    },
    async deleteRecord(collection, id) {
      await query('DELETE FROM records WHERE collection = $1 AND id = $2', [collection, id]);
    },
    async replaceCollection(collection, records) {
      await query('DELETE FROM records WHERE collection = $1', [collection]);
      for (const [index, record] of records.entries()) {
        await query('INSERT INTO records (collection, id, position, patient_id, status, data) VALUES ($1, $2, $3, $4, $5, $6)',
          [collection, record.id, index + 1, record.patientId ?? null, record.status ?? null, JSON.stringify(record)]);
      }
    },
    async insertRevision({ revisionId, kind, collection = null, recordId = null, eventId = null, entry }) {
      const row = await one(`INSERT INTO revisions (seq, revision_id, kind, collection, record_id, event_id, data)
        VALUES ((SELECT coalesce(max(seq), 0) + 1 FROM revisions), $1, $2, $3, $4, $5, $6) RETURNING seq`,
      [revisionId, kind, collection, recordId, eventId, JSON.stringify({ entry })]);
      return Number(row.seq);
    },
    async findRevision(revisionId, kinds) {
      return (await tx.listRevisions({ kinds })).find((revision) => revision.revisionId === revisionId) ?? null;
    },
    async listRevisions({ kinds, afterSeq = 0 } = {}) {
      return (await rows('SELECT seq, revision_id, kind, data FROM revisions WHERE seq > $1 ORDER BY seq', [afterSeq]))
        .filter((row) => !kinds || kinds.includes(row.kind))
        .map((row) => ({ seq: Number(row.seq), revisionId: row.revision_id, kind: row.kind, entry: row.data.entry }));
    },
    // #196: one record's revisions of the given kind in seq order, one bounded page from the revisions_record index (006).
    async listRecordRevisions({ collection, recordId, kind, afterSeq = 0, limit = MAX_EVENT_PAGE }) {
      return (await rows('SELECT seq, revision_id, kind, data FROM revisions WHERE collection = $1 AND record_id = $2 AND kind = $3 AND seq > $4 ORDER BY seq LIMIT $5',
        [collection, recordId, kind, afterSeq, bounded(limit)]))
        .map((row) => ({ seq: Number(row.seq), revisionId: row.revision_id, kind: row.kind, entry: row.data.entry }));
    },
    async maxRevisionSeq() {
      return Number((await one('SELECT coalesce(max(seq), 0) AS seq FROM revisions')).seq);
    },
    async latestRevisionSeq(collection, recordId) {
      // #151: the record's own revisions and whole-state restores (no collection or record id); each half uses revisions_record.
      return Number((await one(`SELECT coalesce(greatest(
        (SELECT max(seq) FROM revisions WHERE collection = $1 AND record_id = $2),
        (SELECT max(seq) FROM revisions WHERE collection IS NULL AND record_id IS NULL AND kind = 'restore')), 0) AS seq`, [collection, recordId])).seq);
    },
    async insertEvent(event, fingerprint) {
      const row = await one(`INSERT INTO audit_events (sequence, event_id, request_id, action, fingerprint, data)
        VALUES ((SELECT coalesce(max(sequence), 0) + 1 FROM audit_events), $1, $2, $3, $4, $5) RETURNING sequence`,
      [event.eventId, event.requestId, event.action, fingerprint, JSON.stringify(event)]);
      return { ...event, sequence: Number(row.sequence) };
    },
    async findEventByRequest(requestId, action) {
      const row = await one('SELECT sequence, fingerprint, data FROM audit_events WHERE request_id = $1 AND action = $2 ORDER BY sequence LIMIT 1', [requestId, action]);
      return row ? { fingerprint: row.fingerprint, event: eventOf(row) } : null;
    },
    async getEvent(eventId) {
      const row = await one('SELECT sequence, data FROM audit_events WHERE event_id = $1', [eventId]);
      return row ? eventOf(row) : undefined; // undefined, like the SQLite adapter
    },
    async listEvents({ afterSequence = 0, throughSequence, order = 'asc', limit = 1000, action, requestId } = {}) {
      const args = [afterSequence, action ?? null, requestId ?? null, bounded(limit)];
      const filters = 'sequence > $1 AND ($2::text IS NULL OR action = $2) AND ($3::text IS NULL OR request_id = $3)';
      const sql = order === 'desc'
        ? `SELECT sequence, data FROM audit_events WHERE ${filters} AND sequence <= $5 ORDER BY sequence DESC LIMIT $4`
        : `SELECT sequence, data FROM audit_events WHERE ${filters} ORDER BY sequence LIMIT $4`;
      return (await rows(sql, order === 'desc' ? [...args, throughSequence ?? null] : args)).map(eventOf);
    },
    async eventStats() {
      const row = await one('SELECT count(*) AS count, coalesce(max(sequence), 0) AS last FROM audit_events');
      return { eventCount: Number(row.count), lastSequence: Number(row.last) };
    },
    async getRequest(requestId) {
      const row = await one('SELECT fingerprint, event_id, data FROM requests WHERE request_id = $1', [requestId]);
      return row ? { fingerprint: row.fingerprint, result: row.data.result, eventId: row.event_id } : null;
    },
    async putRequest({ requestId, fingerprint, result, eventId, createdAt }) {
      await query('INSERT INTO requests (request_id, fingerprint, event_id, created_at, data) VALUES ($1, $2, $3, $4, $5)',
        [requestId, fingerprint, eventId, createdAt, JSON.stringify({ result })]);
    },
    async getLease(kind, key) {
      const row = await one('SELECT owner, fence, expires_at, state FROM leases WHERE kind = $1 AND lease_key = $2', [kind, key]);
      return row ? { kind, key, owner: row.owner, fence: Number(row.fence), expiresAt: Number(row.expires_at), state: row.state } : null;
    },
    async putLease({ kind, key, owner, fence, expiresAt, state }) {
      await query(`INSERT INTO leases (kind, lease_key, owner, fence, expires_at, state) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (kind, lease_key) DO UPDATE SET owner = excluded.owner, fence = excluded.fence,
        expires_at = excluded.expires_at, state = excluded.state`, [kind, key, owner, fence, expiresAt, state]);
    },
    async listLeases({ kind, state, expiresAtOrBefore, limit = 100 }) {
      return (await rows('SELECT lease_key FROM leases WHERE kind = $1 AND state = $2 AND expires_at <= $3 ORDER BY expires_at, lease_key LIMIT $4',
        [kind, state, expiresAtOrBefore, bounded(limit, 1000)])).map((row) => row.lease_key);
    },
    async getImportRow(rowKey) {
      const row = await one('SELECT payload_hash, event_id FROM legacy_import_rows WHERE row_key = $1', [rowKey]);
      return row ? { payloadHash: row.payload_hash, eventId: row.event_id } : null;
    },
    async putImportRow({ rowKey, payloadHash, eventId, batchId, sourceRef, importedAt }) {
      await query('INSERT INTO legacy_import_rows (row_key, payload_hash, event_id, batch_id, source_ref, imported_at) VALUES ($1, $2, $3, $4, $5, $6)',
        [rowKey, payloadHash, eventId, batchId, sourceRef, importedAt]);
    },
    async importRowCount() {
      return Number((await one('SELECT count(*) AS n FROM legacy_import_rows')).n);
    },
    // Hash-chained, append-only. The chain head moves in the same transaction, under the writer lock.
    async insertAgentMessage(row) {
      if ((row.depth != null || row.parentMessageId != null) && !await tx.agentHopWritesReady()) {
        throw new StorageError("Agent hop writes require PostgreSQL reader activation", { code: "AGENT_HOP_ROLLOUT_PENDING" });
      }
      const inserted = await one(`INSERT INTO agent_messages (seq, message_id, conversation_id, run_id, from_agent, to_agent, kind, content,
        initiator, created_at, event_id, prev_hash, hash, parent_message_id, depth)
        VALUES ((SELECT coalesce(max(seq), 0) + 1 FROM agent_messages), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING seq`,
      [row.messageId, row.conversationId, row.runId ?? null, row.fromAgent, row.toAgent, row.kind, row.content,
        JSON.stringify(row.initiator), row.createdAt, row.eventId, row.prevHash, row.hash, row.parentMessageId ?? null, row.depth ?? null]);
      await query("UPDATE chain_heads SET hash = $1 WHERE name = 'agent_messages'", [row.hash]);
      return Number(inserted.seq);
    },
    async lastAgentMessageHash() {
      return (await one("SELECT hash FROM chain_heads WHERE name = 'agent_messages'"))?.hash ?? null;
    },
    async listAgentMessages({ conversationId, afterSeq = 0, limit = 1000 } = {}) {
      return (await rows('SELECT * FROM agent_messages WHERE seq > $1 AND ($2::text IS NULL OR conversation_id = $2) ORDER BY seq LIMIT $3',
        [afterSeq, conversationId ?? null, bounded(limit)])).map(agentMessageOf);
    },
    async agentConversationContext(runId) {
      if (!runId) return {};
      const start = (await tx.findEventByRequest(runId, 'workflow.run_start'))?.event;
      const consultation = start?.causationId ? await tx.getEvent(start.causationId) : null;
      if (consultation?.action !== 'rx_consultation' || consultation.target?.type !== 'visit') return {};
      const visitId = consultation.target.id;
      return { visitId, patientId: (await tx.getRecord('visits', visitId))?.patientId ?? null };
    },
    async upsertAgentConversation(row) {
      await query(`INSERT INTO agent_conversations (conversation_id, run_id, from_agent, to_agent, patient_id, visit_id,
        initiator, outcome, started_at, last_seq) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (conversation_id) DO UPDATE SET outcome = excluded.outcome, last_seq = excluded.last_seq`,
      [row.conversationId, row.runId ?? null, row.fromAgent, row.toAgent, row.patientId ?? null, row.visitId ?? null,
        JSON.stringify(row.initiator), row.outcome, row.startedAt, row.lastSeq]);
    },
    async agentConversationsNeedRebuild() {
      return !(await one('SELECT 1 FROM agent_conversations LIMIT 1')) && !!(await one('SELECT 1 FROM agent_messages LIMIT 1'));
    },
    async listAgentConversations({ filters = {}, before, limit = 1000 } = {}) {
      const args = [];
      const sql = agentWhere(filters, 'c', args);
      if (before) {
        args.push(before.startedAt, before.conversationId);
        sql.push(`(c.started_at < $${args.length - 1} OR (c.started_at = $${args.length - 1} AND c.conversation_id < $${args.length}))`);
      }
      args.push(bounded(limit));
      return (await rows(`SELECT c.* FROM agent_conversations c WHERE ${sql.join(' AND ')}
        ORDER BY c.started_at DESC, c.conversation_id DESC LIMIT $${args.length}`, args)).map(conversationOf);
    },
    async listFilteredAgentMessages({ conversationId, filters = {}, afterSeq = 0, limit = 1000 } = {}) {
      const args = [];
      const sql = agentWhere({ ...filters, ...(conversationId ? { conversationId } : {}) }, 'm', args);
      args.push(afterSeq); sql.push(`m.seq > $${args.length}`);
      args.push(bounded(limit));
      return (await rows(`SELECT m.* FROM agent_messages m LEFT JOIN agent_conversations c ON c.conversation_id = m.conversation_id
        WHERE ${sql.join(' AND ')} ORDER BY m.seq LIMIT $${args.length}`, args)).map(agentMessageOf);
    },
    async insertControlledSubstance(row) {
      const inserted = await one(`INSERT INTO controlled_substance_log (seq, entry_id, visit_id, patient_id, drug_name, fda_reference, schedule,
        quantity, units, prescribed_by, dea_registration, prescribed_at, approved_by, event_id, prev_hash, hash)
        VALUES ((SELECT coalesce(max(seq), 0) + 1 FROM controlled_substance_log), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING seq`,
      [row.entry_id, row.visit_id, row.patient_id, row.drug_name, row.fda_reference ?? null, row.schedule, row.quantity, row.units,
        row.prescribed_by, row.dea_registration, row.prescribed_at, row.approved_by, row.event_id, row.prev_hash, row.hash]);
      await query("UPDATE chain_heads SET hash = $1 WHERE name = 'controlled_substance_log'", [row.hash]);
      return Number(inserted.seq);
    },
    async lastControlledSubstanceHash() {
      return (await one("SELECT hash FROM chain_heads WHERE name = 'controlled_substance_log'"))?.hash ?? null;
    },
    // #196: the rows with these entry ids (unique index), in seq order; at most MAX_ID_LOOKUP ids per call.
    async findControlledSubstances(entryIds) {
      const ids = boundedIds(entryIds);
      if (!ids.length) return [];
      return (await rows("SELECT * FROM controlled_substance_log WHERE entry_id = ANY($1::text[]) ORDER BY seq", [ids]))
        .map((row) => ({ ...row, seq: Number(row.seq), quantity: Number(row.quantity) }));
    },
    async listControlledSubstances({ afterSeq = 0, limit = MAX_EVENT_PAGE, prescribedFrom = null, prescribedBefore = null } = {}) {
      return (await rows(`SELECT * FROM controlled_substance_log WHERE seq > $1 AND ($2::text IS NULL OR prescribed_at >= $2)
        AND ($3::text IS NULL OR prescribed_at < $3) ORDER BY seq LIMIT $4`, [afterSeq, prescribedFrom, prescribedBefore, bounded(limit, MAX_EVENT_PAGE + 1)]))
        .map((row) => ({ ...row, seq: Number(row.seq), quantity: Number(row.quantity) }));
    },
    async insertCatalogFlag(row) {
      await query(`INSERT INTO catalog_flags (position, id, catalog_version, patient_id, visit_id, medication_index, cfr, change, confidence, prescribed_by, created_at)
        VALUES ((SELECT coalesce(max(position), 0) + 1 FROM catalog_flags), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [row.id, row.catalogVersion, row.patientId, row.visitId, row.medicationIndex, row.cfr, row.change, row.confidence, row.prescribedBy ?? null, row.createdAt]);
    },
    async listCatalogFlags() {
      return (await rows('SELECT * FROM catalog_flags ORDER BY created_at DESC, position')).map((row) => ({
        id: row.id, catalogVersion: row.catalog_version, patientId: row.patient_id, visitId: row.visit_id,
        medicationIndex: row.medication_index, cfr: row.cfr, change: row.change, confidence: row.confidence,
        prescribedBy: row.prescribed_by, createdAt: row.created_at,
      }));
    },
    async hasCatalogFlagAck(flagId, actorId) {
      return !!(await one('SELECT 1 FROM catalog_flag_acks WHERE flag_id = $1 AND actor_id = $2', [flagId, actorId]));
    },
    async insertCatalogFlagAck({ flagId, actorId, createdAt }) {
      await query('INSERT INTO catalog_flag_acks (flag_id, actor_id, created_at) VALUES ($1, $2, $3)', [flagId, actorId, createdAt]);
    },
    async getMeta(key) {
      return (await one('SELECT value FROM meta WHERE key = $1', [key]))?.value ?? null;
    },
    // K3: the clinic_id_write_once trigger rejects a changed clinic_id; the same value is a harmless no-op.
    async setMeta(key, value) {
      await query('INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, String(value)]);
    },
    // #140 snapshots: listing never reads bodies.
    async insertSnapshot({ id, createdAt, trigger, patients, visits, clinicId = null, sha256, body }) {
      await query('INSERT INTO snapshots (id, created_at, trigger, patients, visits, clinic_id, sha256, body) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [id, createdAt, trigger, patients, visits, clinicId, sha256, Buffer.from(body)]);
    },
    async listSnapshots() {
      return (await rows('SELECT id, created_at, trigger, patients, visits, clinic_id, sha256, quarantined FROM snapshots ORDER BY id COLLATE "C"')).map(snapshotOf);
    },
    async getSnapshot(id) {
      const row = await one('SELECT * FROM snapshots WHERE id = $1', [id]);
      return row ? { ...snapshotOf(row), body: Buffer.from(row.body) } : null;
    },
    async deleteSnapshot(id) {
      await query('DELETE FROM snapshots WHERE id = $1', [id]);
    },
    async quarantineSnapshot(id) {
      await query('UPDATE snapshots SET quarantined = true WHERE id = $1', [id]);
    },
    async insertPhotoBlob(clinicId, { sha256, bytes, size, mimeType, width, height }) {
      const result = await query(`INSERT INTO photo_blobs (clinic_id, sha256, bytes, size, mime_type, width, height)
        VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (clinic_id, sha256) DO NOTHING`, [clinicId, sha256, bytes, size, mimeType, width, height]);
      return result.rowCount === 1;
    },
    async getPhotoBlob(clinicId, sha256) {
      const row = await one('SELECT * FROM photo_blobs WHERE clinic_id = $1 AND sha256 = $2', [clinicId, sha256]);
      return row ? photoBlobOf(row) : null;
    },
    async insertPhotoAttachment(clinicId, { id, patientId, visitId, mainHash, thumbnailHash, addedBy, addedAt, addedEventId }) {
      await query(`INSERT INTO photo_attachments (clinic_id, id, patient_id, visit_id, main_hash, thumbnail_hash, added_by, added_at, added_event_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [clinicId, id, patientId, visitId, mainHash, thumbnailHash, addedBy, addedAt, addedEventId]);
    },
    async setPhotoAttachmentActive(clinicId, id, active) {
      if (active) await query('INSERT INTO active_photo_attachments (clinic_id, id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [clinicId, id]);
      else await query('DELETE FROM active_photo_attachments WHERE clinic_id = $1 AND id = $2', [clinicId, id]);
    },
    async getPhotoAttachment(clinicId, id, { includeDetached = false } = {}) {
      const row = await one(`SELECT p.* FROM photo_attachments p WHERE p.clinic_id = $1 AND p.id = $2 AND ($3 OR EXISTS
        (SELECT 1 FROM active_photo_attachments a WHERE a.clinic_id = p.clinic_id AND a.id = p.id))`, [clinicId, id, includeDetached]);
      return row ? photoAttachmentOf(row) : null;
    },
    async listPhotoAttachments(clinicId, { patientId = null, visitId = null } = {}) {
      return (await rows(`SELECT p.* FROM active_photo_attachments a JOIN photo_attachments p USING (clinic_id, id)
        WHERE p.clinic_id = $1 AND ($2::text IS NULL OR p.patient_id = $2) AND ($3::text IS NULL OR p.visit_id = $3)
        ORDER BY p.id COLLATE "C"`, [clinicId, patientId, visitId])).map(photoAttachmentOf);
    },
    async getArchiveCheckpoint(scope, clinicId) {
      const row = await one('SELECT state, pending_body, pending_sha256 FROM archive_checkpoints WHERE scope = $1 AND clinic_id = $2', [scope, clinicId]);
      return row ? { state: row.state ?? null, pendingBody: row.pending_body ? Buffer.from(row.pending_body) : null, pendingSha256: row.pending_sha256 ?? null } : null;
    },
    async putArchiveCheckpoint({ scope, clinicId, state, updatedAt }) {
      await query(`INSERT INTO archive_checkpoints (scope, clinic_id, state, updated_at) VALUES ($1, $2, $3, $4)
        ON CONFLICT (scope, clinic_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`, [scope, clinicId, JSON.stringify(state), updatedAt]);
    },
    async putArchivePendingBody({ scope, clinicId, body, sha256, updatedAt }) {
      await query(`INSERT INTO archive_checkpoints (scope, clinic_id, state, pending_body, pending_sha256, updated_at) VALUES ($1, $2, NULL, $3, $4, $5)
        ON CONFLICT (scope, clinic_id) DO UPDATE SET pending_body = excluded.pending_body, pending_sha256 = excluded.pending_sha256,
        updated_at = excluded.updated_at`, [scope, clinicId, body ? Buffer.from(body) : null, sha256 ?? null, updatedAt]);
    },
    async insertAlert({ alert, severity, clinicId, at, details, delivery }) {
      const row = await one(`INSERT INTO alerts (seq, alert, severity, clinic_id, at, details, delivery)
        VALUES ((SELECT coalesce(max(seq), 0) + 1 FROM alerts), $1, $2, $3, $4, $5, $6) RETURNING seq`,
      [alert, severity, clinicId, at, JSON.stringify(details ?? {}), delivery]);
      return Number(row.seq);
    },
    async listAlerts({ delivery = null, limit = 1000 } = {}) {
      return (await rows('SELECT * FROM alerts WHERE ($1::text IS NULL OR delivery = $1) ORDER BY seq LIMIT $2', [delivery, bounded(limit)])).map(alertOf);
    },
    async updateAlertDelivery(seq, { delivery, attempts, lastAttemptAt = null }) {
      await query('UPDATE alerts SET delivery = $1, attempts = $2, last_attempt_at = $3 WHERE seq = $4', [delivery, attempts, lastAttemptAt, seq]);
    },
    // #139 durable state (see authorityPort.js). Table names come only from the STATE_TABLES allowlist.
    async putState(table, { id, owner = null, data, expiresAt }) {
      const name = stateTable(table);
      await query(`INSERT INTO ${name} (id, seq, owner, data, expires_at) VALUES ($1, (SELECT coalesce(max(seq), 0) + 1 FROM ${name}), $2, $3, $4)
        ON CONFLICT (id) DO UPDATE SET owner = excluded.owner, data = excluded.data, expires_at = excluded.expires_at`,
      [id, owner, JSON.stringify(data), expiresAt]);
    },
    async getState(table, id, { now = null } = {}) {
      return stateRow(await one(`SELECT id, owner, data, expires_at FROM ${stateTable(table)} WHERE id = $1 AND ($2::bigint IS NULL OR expires_at > $2)`, [id, now]));
    },
    async updateState(table, id, data) {
      return (await query(`UPDATE ${stateTable(table)} SET data = $2 WHERE id = $1`, [id, JSON.stringify(data)])).rowCount > 0;
    },
    async takeState(table, id, { now = null, owner } = {}) {
      return stateRow(await one(`DELETE FROM ${stateTable(table)} WHERE id = $1 AND ($2::bigint IS NULL OR expires_at > $2)
        AND (NOT $3::boolean OR owner IS NOT DISTINCT FROM $4) RETURNING id, owner, data, expires_at`, [id, now, owner !== undefined, owner ?? null]));
    },
    // #261: with afterSeq (a keyset cursor), only rows after it, each with its seq, so a caller can page every row.
    async listState(table, { now = null, owner, limit = MAX_EVENT_PAGE, afterSeq } = {}) {
      const paged = afterSeq !== undefined;
      if (paged && !Number.isSafeInteger(afterSeq)) throw new TypeError("afterSeq must be an integer");
      return (await rows(`SELECT id, seq, owner, data, expires_at FROM ${stateTable(table)} WHERE ($1::bigint IS NULL OR expires_at > $1)
        AND (NOT $2::boolean OR owner IS NOT DISTINCT FROM $3) AND seq > $5 ORDER BY seq LIMIT $4`, [now, owner !== undefined, owner ?? null, bounded(limit), paged ? afterSeq : -1]))
        .map((row) => (paged ? { ...stateRow(row), seq: Number(row.seq) } : stateRow(row)));
    },
    async countState(table, { now = null, owner } = {}) {
      return Number((await one(`SELECT count(*) AS n FROM ${stateTable(table)} WHERE ($1::bigint IS NULL OR expires_at > $1)
        AND (NOT $2::boolean OR owner IS NOT DISTINCT FROM $3)`, [now, owner !== undefined, owner ?? null])).n);
    },
    // #186: one aggregate over the live rows; field names come only from the STATS_FIELDS allowlist.
    async stateStats(table, { now = null, ...options } = {}) {
      const name = stateTable(table);
      const { groupBy, oldest } = statsFields(options);
      const group = groupBy ? `data->>'${groupBy}'` : 'NULL::text';
      const min = oldest ? `min(CASE WHEN jsonb_typeof(data->'${oldest}') = 'number' THEN (data->>'${oldest}')::double precision END)` : 'NULL::double precision';
      return statsOf(await rows(`SELECT ${group} AS grp, count(*) AS n, ${min} AS oldest FROM ${name} WHERE ($1::bigint IS NULL OR expires_at > $1) GROUP BY 1`, [now]), groupBy);
    },
    async deleteState(table, id) {
      await query(`DELETE FROM ${stateTable(table)} WHERE id = $1`, [id]);
    },
    async takeExpiredState(table, { now, limit = 100 }) {
      const name = stateTable(table);
      return (await rows(`DELETE FROM ${name} WHERE id IN (SELECT id FROM ${name} WHERE expires_at <= $1 ORDER BY seq LIMIT $2)
        RETURNING id, seq, owner, data, expires_at`, [now, bounded(limit, 1000)])).sort((x, y) => Number(x.seq) - Number(y.seq)).map(stateRow);
    },
    async sweepState({ now }) {
      let removed = 0;
      for (const table of [...STATE_TABLES.filter((name) => name !== 'pending_approvals'), 'rate_windows']) {
        removed += (await query(`DELETE FROM ${table} WHERE expires_at <= $1`, [now])).rowCount;
      }
      // #180 HA-04: expired turn lease rows (see sqliteAuthority.js sweepState). Not counted in removed.
      await query("DELETE FROM leases WHERE kind = 'turn' AND expires_at <= $1", [now]);
      return removed;
    },
    async hitRateWindow({ key, windowMs, now }) {
      const row = await one(`INSERT INTO rate_windows AS w (key, count, reset_at, expires_at) VALUES ($1, 1, $2, $2)
        ON CONFLICT (key) DO UPDATE SET
          count = CASE WHEN w.reset_at <= $3 THEN 1 ELSE w.count + 1 END,
          reset_at = CASE WHEN w.reset_at <= $3 THEN excluded.reset_at ELSE w.reset_at END,
          expires_at = CASE WHEN w.reset_at <= $3 THEN excluded.expires_at ELSE w.expires_at END
        RETURNING count, reset_at`, [key, now + windowMs, now]);
      return { count: Number(row.count), resetAt: Number(row.reset_at) };
    },
    // #138 roster (no delete operation exists) and the versioned catalog (see authorityPort.js).
    async listVeterinarians() {
      return (await rows('SELECT * FROM veterinarians ORDER BY position')).map(veterinarianOf);
    },
    async getVeterinarian(id) {
      return veterinarianOf(await one('SELECT * FROM veterinarians WHERE id = $1', [id]));
    },
    async insertVeterinarian(row) {
      await query(`INSERT INTO veterinarians (id, position, clinic_id, name, specialty, staff_id, dea_registration, dea_expires_at, active, revision, created_at, updated_at)
        VALUES ($1, (SELECT coalesce(max(position), 0) + 1 FROM veterinarians), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [row.id, row.clinicId ?? null, row.name, row.specialty ?? null, row.staffId ?? null, row.deaRegistration ?? null, row.deaExpiresAt ?? null,
        row.active !== false, row.revision, row.createdAt, row.updatedAt]);
    },
    async updateVeterinarian(row, { expectedRevision }) {
      return (await query(`UPDATE veterinarians SET name = $1, specialty = $2, staff_id = $3, dea_registration = $4, dea_expires_at = $5, active = $6,
        revision = $7, updated_at = $8 WHERE id = $9 AND revision = $10`, [row.name, row.specialty ?? null, row.staffId ?? null, row.deaRegistration ?? null,
        row.deaExpiresAt ?? null, row.active !== false, row.revision, row.updatedAt, row.id, expectedRevision])).rowCount > 0;
    },
    async getCatalogVersion(catalogVersion) {
      return catalogVersionOf(await one('SELECT * FROM catalog_versions WHERE catalog_version = $1', [catalogVersion]));
    },
    async listCatalogVersions() {
      return (await rows('SELECT * FROM catalog_versions ORDER BY catalog_version')).map(catalogVersionOf);
    },
    async insertCatalogVersion({ catalogVersion, manifestHash, manifest, artifacts, diff = null, contentMeta, loadedAt, drugs, controlledNames, extraLabel, exclusions }) {
      await query(`INSERT INTO catalog_versions (catalog_version, manifest_hash, manifest, artifacts, diff, content_meta, drug_count, loaded_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [catalogVersion, manifestHash, JSON.stringify(manifest), JSON.stringify(artifacts),
        diff === null ? null : JSON.stringify(diff), JSON.stringify(contentMeta), drugs.length, loadedAt]);
      // One statement per child table: unnest keeps the load to five round trips for any catalog size.
      const positions = (list) => list.map((_, index) => index + 1);
      await query(`INSERT INTO catalog_drugs (catalog_version, position, cfr, data)
        SELECT $1, p, c, d FROM unnest($2::int[], $3::text[], $4::jsonb[]) AS u(p, c, d)`,
      [catalogVersion, positions(drugs), drugs.map((drug) => drug.cfr), drugs.map((drug) => JSON.stringify(drug))]);
      await query(`INSERT INTO dea_controlled_names (catalog_version, position, name, schedule, citation, kind, data)
        SELECT $1, p, n, s, c, k, d FROM unnest($2::int[], $3::text[], $4::text[], $5::text[], $6::text[], $7::jsonb[]) AS u(p, n, s, c, k, d)`,
      [catalogVersion, positions(controlledNames), ...['name', 'schedule', 'citation', 'kind'].map((key) => controlledNames.map((entry) => entry[key])),
        controlledNames.map((entry) => JSON.stringify(entry))]);
      for (const [table, names] of [['extra_label_drugs', extraLabel], ['name_exclusions', exclusions]]) {
        await query(`INSERT INTO ${table} (catalog_version, position, name) SELECT $1, p, n FROM unnest($2::int[], $3::text[]) AS u(p, n)`,
          [catalogVersion, positions(names), names]);
      }
    },
    async getCatalogContent(catalogVersion) {
      if (!(await one('SELECT 1 AS present FROM catalog_versions WHERE catalog_version = $1', [catalogVersion]))) return null;
      const list = async (sql) => rows(sql, [catalogVersion]);
      return {
        drugs: (await list('SELECT data FROM catalog_drugs WHERE catalog_version = $1 ORDER BY position')).map((row) => row.data),
        controlledNames: (await list('SELECT data FROM dea_controlled_names WHERE catalog_version = $1 ORDER BY position')).map((row) => row.data),
        extraLabel: (await list('SELECT name FROM extra_label_drugs WHERE catalog_version = $1 ORDER BY position')).map((row) => row.name),
        exclusions: (await list('SELECT name FROM name_exclusions WHERE catalog_version = $1 ORDER BY position')).map((row) => row.name),
      };
    },
    async getActiveCatalog() {
      const row = await one('SELECT * FROM catalog_active WHERE id = 1');
      return row ? { catalogVersion: row.catalog_version, activatedAt: row.activated_at, activatedBy: row.activated_by, seq: Number(row.seq) } : null;
    },
    async setActiveCatalog({ catalogVersion, activatedAt, activatedBy, previousVersion = null, eventId = null }) {
      const row = await one(`INSERT INTO catalog_activations (seq, catalog_version, previous_version, activated_at, activated_by, event_id)
        VALUES ((SELECT coalesce(max(seq), 0) + 1 FROM catalog_activations), $1, $2, $3, $4, $5) RETURNING seq`,
      [catalogVersion, previousVersion, activatedAt, activatedBy, eventId]);
      await query(`INSERT INTO catalog_active (id, catalog_version, activated_at, activated_by, seq) VALUES (1, $1, $2, $3, $4)
        ON CONFLICT (id) DO UPDATE SET catalog_version = excluded.catalog_version, activated_at = excluded.activated_at,
        activated_by = excluded.activated_by, seq = excluded.seq`, [catalogVersion, activatedAt, activatedBy, row.seq]);
      return Number(row.seq);
    },
    async listCatalogActivations() {
      return (await rows('SELECT * FROM catalog_activations ORDER BY seq')).map((row) => ({ seq: Number(row.seq), catalogVersion: row.catalog_version,
        previousVersion: row.previous_version ?? null, activatedAt: row.activated_at, activatedBy: row.activated_by, eventId: row.event_id ?? null }));
    },
    // PostgreSQL has no quick_check; prove the schema answers and the chain heads are intact.
    async quickCheck() {
      const { count } = await one('SELECT count(*) AS count FROM chain_heads');
      if (Number(count) !== 2) throw new Error('Storage integrity check failed');
    },
  };
  return assertTransactionPort(tx);
}

// Driver/connection failures are tagged where they happen, so callback errors can pass through untouched.
const driverErrors = new WeakSet();
const tagged = (error) => { if (error && typeof error === 'object') driverErrors.add(error); return error; };
// #234: the session is gone (connection exception class 08, admin shutdown or termination 57P01-57P05, idle-in-
// transaction timeout 25P03, transaction timeout 25P04). The operation fails as STORAGE_UNAVAILABLE and is never retried.
const CONNECTION_LOST = /^(08...|57P0[1-5]|25P0[34])$/;
const toStorageError = (error, write) => {
  if (CONNECTION_LOST.test(error.code ?? '')) return storageUnavailable(error);
  if (BUSY.has(error.code)) return storageBusy(error);
  return write && typeof error.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code) ? storageWriteFailed(error) : storageUnavailable(error);
};
const HEALTH = Symbol('postgresHealth');

export function createPostgresAuthority({
  pool: suppliedPool, connectionString, schema = 'vetscribe', maxAttempts = 4,
  migrationsDir = MIGRATIONS_DIR, appVersion = APP_VERSION,
} = {}) {
  const schemaName = ident(schema);
  compareAppVersions(appVersion, appVersion);
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) throw new Error('Invalid retry bound');
  if (!suppliedPool && !connectionString) throw new Error('createPostgresAuthority needs a pool or a connectionString');
  const pool = suppliedPool ?? new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000, statement_timeout: 30000 });
  // #234: an idle client that loses its backend is removed by the pool; without a listener its 'error' ends the process.
  // A supplied pool keeps its owner's listener (lib/storage/select.js openPool logs one).
  if (!suppliedPool) pool.on('error', () => {});
  const context = new AsyncLocalStorage();
  const nestedError = () => new Error('Nested authority operations are not supported; reuse the current transaction handle');
  let queue = Promise.resolve();
  let verified = false;
  let ended = null;
  const retries = { serialization: 0, deadlock: 0 }; // #186: counted since this authority was created

  // One in-process queue, as in the SQLite adapter: callbacks never interleave and nested calls reject.
  const serialize = (work) => {
    const store = context.getStore();
    if (store?.lost) return Promise.reject(storageUnavailable()); // #234: a callback abandoned on connection loss
    if (store?.active) return Promise.reject(nestedError());
    const execute = () => {
      const scope = { active: true };
      return context.run(scope, async () => { try { return await work(); } finally { scope.active = false; } });
    };
    const run = queue.then(execute, execute);
    queue = run.catch(() => {});
    return run;
  };

  // #234: a checked-out client is owned from acquisition to release. pg-pool listens for 'error' only while a client
  // is idle, so a backend that ends between statements (25P03 idle-in-transaction timeout, pg_terminate_backend) would
  // otherwise emit an unhandled 'error' and end the process. The lease listens from acquisition, records the first
  // loss, fails every later statement with it, and releases exactly once: a lost or broken client is destroyed, and
  // the listener comes off after the pool has taken the client back (the pool re-attaches its own idle listener).
  async function checkout() {
    let client;
    try { client = await pool.connect(); } catch (error) { throw tagged(error); }
    let released = false;
    const lease = {
      client,
      lost: null,
      onLost: null,
      async query(sql, args = []) {
        if (lease.lost) throw lease.lost;
        try { return await client.query(sql, args); } catch (error) { throw tagged(lease.lost ?? error); }
      },
      release(error) {
        if (released) return;
        released = true;
        const destroy = error ?? lease.lost ?? undefined;
        try { client.release(destroy === undefined ? undefined : destroy instanceof Error ? destroy : true); }
        finally { client.off('error', onError); }
      },
    };
    function onError(error) {
      if (lease.lost) return; // pg emits the backend's FATAL, then the socket end: keep the first
      lease.lost = tagged(error instanceof Error ? error : new Error('PostgreSQL connection lost'));
      try { lease.onLost?.(); } catch { /* observers never change the lifecycle */ }
    }
    client.on('error', onError);
    try {
      await lease.query(`SET search_path TO ${schemaName};
        SELECT set_config('application_name', '${AGENT_HOP_READER_SESSION}', false)
        WHERE starts_with(session_user::text, '${AGENT_HOP_BRIDGE_LOGIN_PREFIX}')`);
    } catch (error) {
      lease.release(true);
      throw error;
    }
    return lease;
  }

  async function verify(options) {
    const lease = await checkout();
    try {
      const applied = (await lease.query(ledger)).rows;
      const expected = await migrations(migrationsDir);
      return { ...verifyLedger(applied, expected, appVersion, options), migrationVersion: versionNumber(expected.at(-1).version) };
    } finally {
      lease.release();
    }
  }

  // #234: one attempt owns one lease. A connection lost at any point before COMMIT is acknowledged fails the attempt
  // promptly as STORAGE_UNAVAILABLE, even while the callback or beforeCommit is still paused, so the serialized queue
  // keeps serving healthy transactions. It is never retried (retryTransaction only replays 40001/40P01). The lost handle
  // is invalidated at once; the abandoned callback's later settlement is observed and discarded, its statements fail,
  // and it cannot start new authority operations. A callback that swallowed the failed statement still fails. A loss
  // during COMMIT is ambiguous and is never reported as committed or replayed. A loss reported after COMMIT was
  // acknowledged keeps the commit. The client is destroyed either way, and released exactly once.
  async function attempt(work, { write, hooks, probe }) {
    const lease = await checkout();
    const query = lease.query;
    const lostError = () => storageUnavailable(lease.lost);
    const scope = context.getStore();
    let active = false;
    let abandon;
    const lost = new Promise((resolve, reject) => { abandon = reject; });
    lost.catch(() => {});
    lease.onLost = () => {
      active = false;
      if (scope) scope.lost = true;
      abandon(lostError());
    };
    // Waits for the callback or hook unless the connection is lost first; a late settlement is never unhandled.
    const unlessLost = (run) => {
      const settled = Promise.resolve().then(run);
      settled.catch(() => {});
      return Promise.race([settled, lost]);
    };
    let open = false;
    let broken;
    try {
      await query(write ? 'BEGIN ISOLATION LEVEL SERIALIZABLE' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      open = true;
      // Takes no snapshot, so the snapshot (first SELECT) starts after every earlier writer committed.
      if (write) await query('LOCK TABLE chain_heads IN EXCLUSIVE MODE');
      const tx = createTx(query);
      const handle = Object.fromEntries(Object.entries(tx).map(([name, operation]) => [name, async (...args) => {
        if (lease.lost) throw lostError();
        if (!active) throw new Error('Transaction is no longer active');
        return await operation(...args);
      }]));
      if (lease.lost) throw lostError();
      active = true;
      let result;
      try { result = await unlessLost(() => work(handle)); } finally { active = false; }
      if (write && hooks?.beforeCommit) await unlessLost(() => hooks.beforeCommit());
      if (lease.lost) throw lostError();
      await query(probe || !write ? 'ROLLBACK' : 'COMMIT');
      open = false;
      if (write && !probe && hooks?.afterCommit) {
        // Committed: a hook failure must surface as-is and never replay the callback.
        try { await hooks.afterCommit(); } catch (error) { throw Object.assign(new Error('afterCommit failed'), { afterCommit: error }); }
      }
      return result;
    } catch (error) {
      // The server's FATAL can reject the active statement before the socket end reaches the client: destroy it.
      if (driverErrors.has(error) && CONNECTION_LOST.test(error.code ?? '')) broken ??= error;
      if (open && !lease.lost && !broken) {
        try { await lease.client.query('ROLLBACK'); } catch (rollbackError) { broken = rollbackError; }
      }
      // A statement that failed because the session ended (its error may arrive before the client's 'error' event).
      if (lease.lost && driverErrors.has(error)) throw lostError();
      throw error;
    } finally {
      lease.release(broken);
    }
  }

  async function transaction(work, options) {
    try {
      return await retryTransaction(() => attempt(work, options), maxAttempts, undefined, (reason) => { retries[reason] += 1; });
    } catch (error) {
      if (error?.afterCommit !== undefined) throw error.afterCommit;
      if (error instanceof StorageError || !driverErrors.has(error)) throw error;
      throw toStorageError(error, options.write);
    }
  }

  async function ensureReady() {
    if (ended) throw storageUnavailable();
    if (verified) return;
    try { await verify(); verified = true; } catch (error) { throw error instanceof StorageError ? error : storageUnavailable(error); }
  }

  // #140 acquireLock: a session-level advisory lock on a dedicated client, kept out of the transaction queue. The lock
  // lives exactly as long as that session: release() unlocks and returns the client, close() releases every held lock
  // first, and a process exit ends the session (the server drops the lock).
  const heldLocks = new Set();
  async function acquireLock(name, options) {
    validateLockRequest(name, options);
    if (ended) throw storageUnavailable();
    let lease;
    try {
      lease = await checkout();
      const key = `vetscribe:${schema}:${name}`;
      const { rows: [row] } = await lease.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked', [key]);
      if (!row.locked) { lease.release(); return null; }
      let released = false;
      const handle = {
        lost: false,
        async renew() { return !handle.lost; },
        async release() {
          if (released) return;
          released = true;
          handle.lost = true;
          heldLocks.delete(handle);
          let broken;
          try { await lease.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key]); } catch (error) { broken = error; }
          lease.release(broken); // a broken session is destroyed, which also drops the lock
        },
      };
      // A dropped session drops the lock: report it as lost.
      lease.onLost = () => { handle.lost = true; };
      if (lease.lost) handle.lost = true;
      heldLocks.add(handle);
      return handle;
    } catch (error) {
      lease?.release(true);
      throw error instanceof StorageError ? error : storageUnavailable(error);
    }
  }

  const authority = {
    schema,
    clockSource: 'database',
    acquireLock,
    ready() { return serialize(async () => { verified = false; await ensureReady(); }); },
    migrationStatus(options) { return serialize(() => verify(options)); },
    agentHopWritesReady() {
      return serialize(async () => {
        await ensureReady();
        const lease = await checkout();
        try { return (await lease.query(AGENT_HOP_WRITE_GATE)).rows[0]?.enabled === true; }
        catch (error) { throw toStorageError(error, false); }
        finally { lease.release(); }
      });
    },
    read(work) { return serialize(async () => { await ensureReady(); return transaction(work, { write: false }); }); },
    write(work, hooks) { return serialize(async () => { await ensureReady(); return transaction(work, { write: true, hooks }); }); },
    // #186 OBS-01: pool state and retry counts for the metrics scrape; numbers only, read without a connection.
    metrics() {
      return {
        pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount, max: pool.options?.max ?? null },
        retries: { ...retries },
      };
    },
    probeWrite() {
      return serialize(async () => {
        await ensureReady();
        try {
          await transaction(async (tx) => { await tx.setMeta('write_probe', new Date().toISOString()); }, { write: true, probe: true });
        } catch (error) {
          throw storageUnavailable(error); // as in the SQLite adapter: any probe failure means "cannot take writes"
        }
      });
    },
    // Waits for in-flight work, then drains the pool once (K2). Later calls fail with STORAGE_UNAVAILABLE.
    close() {
      return serialize(async () => {
        verified = false;
        for (const handle of [...heldLocks]) await handle.release().catch(() => {});
        ended ??= pool.end();
        await ended;
      });
    },
    // Out of the queue on purpose: a health probe must not wait behind a long write.
    async [HEALTH]() {
      if (ended) throw storageUnavailable();
      return (await verify()).migrationVersion;
    },
  };
  return authority;
}

// K2 health: { ok, migrationVersion }. Never includes connection details or error text.
export async function postgresHealth(authority, { timeoutMs = 2000 } = {}) {
  const down = { ok: false, migrationVersion: null };
  if (typeof authority?.[HEALTH] !== 'function') return down;
  let timer;
  try {
    const timeout = new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs, down); });
    return await Promise.race([authority[HEALTH]().then((migrationVersion) => ({ ok: true, migrationVersion })), timeout]);
  } catch {
    return down;
  } finally {
    clearTimeout(timer);
  }
}
