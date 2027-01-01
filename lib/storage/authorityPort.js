// The authority port: the ONLY interface lib/store.js uses to reach durable clinical storage.
// The default adapter is lib/storage/sqliteAuthority.js (Node 24 node:sqlite, one file per clinic
// volume). A managed SQL adapter (for example PostgreSQL) can implement the same port later
// without changing domain callers of createStore.
// PostgreSQL (#135, lib/storage/postgresAuthority.js): createPostgresAuthority({ pool | connectionString, schema,
// maxAttempts }) runs on an unprivileged app-role pool. migratePostgres({ pool, schema, appRole }) is a separate
// deploy step run by the schema-owning migrator; ready() only verifies migration checksums. Writes are SERIALIZABLE
// and take one writer lock first, so log sequences stay contiguous and hash chains advance in commit order across
// processes. A serialization failure or deadlock re-runs the WHOLE write callback (bounded), so callbacks keep
// external side effects outside the transaction. postgresHealth(authority) -> { ok, migrationVersion }.
// close() drains the pool. clinic_id metadata is write-once on both adapters (rewriting the same value is a no-op).
//
// Port contract (all methods async):
//   ready()                      open, migrate legacy input once, repair projections; throws StorageError
//   read(work)                   run work(tx) against a consistent committed snapshot
//   write(work, hooks?)          run work(tx) in ONE serializable transaction (SQLite: BEGIN IMMEDIATE);
//                                hooks.beforeCommit/afterCommit are fault-injection seams for crash tests
//   probeWrite()                 prove the authority can currently take a write lock and write, then roll back
//   acquireLock(name, { ttlMs }) (#140) exclusive named lock across processes, OUTSIDE any transaction (never call it
//                                from a callback). Resolves { fence, lost, renew(), release() } or null while another
//                                holder has it. name: LOCK_NAME token; ttlMs: 1000..3600000 (default 60000).
//                                SQLite: a fenced lease row (leases kind "exclusive-lock") renewed by heartbeat every
//                                ttlMs/3 and taken over only after it expires; renew() is false once fenced out (lost).
//                                PostgreSQL: pg_try_advisory_lock on a dedicated session, dropped by release(), close()
//                                or process exit (the session ends). release() is idempotent.
//   close()
//   clockSource                  (#178 HA-02, K2) "database" (PostgreSQL) or "host" (SQLite): which clock tx.now() reads.
// Transaction handle (tx) operations ALL return promises (including failures). Callbacks await
// every operation before returning. Handles expire when their callback completes. read/write
// callbacks may await arbitrary work; no other operation on this authority may interleave.
// Nested authority calls reject promptly; reuse the current tx instead. Lease transaction
// handles exposed by createStore follow the same async rule.
// Transaction handle (tx) operations, all executed inside the surrounding transaction:
//   listRecords(collection) getRecord(collection, id) putRecord(collection, record) deleteRecord(collection, id)
//   replaceCollection(collection, records) insertRevision(revision) findRevision(id, kinds) listRevisions({ kinds, afterSeq }) maxRevisionSeq()
//   latestRevisionSeq(collection, recordId) -> the largest seq among that record's revisions and every whole-state
//                                restore (kind "restore", no collection or record id), 0 when none (#151)
//   insertEvent(event, fingerprint) -> committed event with sequence   findEventByRequest(requestId, action)
//   getEvent(eventId) listEvents({ afterSequence, throughSequence, order, limit, action, requestId }) eventStats()
//                                listEvents order "asc" (default): sequence > afterSequence, ascending. order "desc" (#37):
//                                afterSequence < sequence <= throughSequence, newest first. Both bounded by limit and served
//                                from the sequence index (never a full read and reverse).
//   getRequest(requestId) putRequest(row) getMeta(key) setMeta(key, value) quickCheck()
//   now() -> epoch ms            (#178 HA-02, K2) the time every lease, expiry and claim in this transaction is decided on.
//                                PostgreSQL: the database clock (clock_timestamp()), read once per transaction handle and
//                                cached, so a retried transaction reads it again. SQLite: Date.now() (one host by design).
//   getLease(kind, key) putLease({ kind, key, owner, fence, expiresAt, state })
//   listLeases({ kind, state, expiresAtOrBefore, limit })   (#17 additive lease/claim table; see lib/leases.js)
//   getImportRow(rowKey) putImportRow(row) importRowCount()   (#21 additive legacy history import ledger)
//   agentHopWritesReady() -> bool (#342/#343): PostgreSQL checks the activation view in this transaction. SQLite is ready.
//   insertAgentMessage(row) lastAgentMessageHash() listAgentMessages({ conversationId, afterSeq, limit })
//   agentConversationContext(runId) upsertAgentConversation(row) agentConversationsNeedRebuild()
//   listAgentConversations({ filters, before, limit }) listFilteredAgentMessages({ conversationId, filters, afterSeq, limit })
//                                (mutable derived agent_conversations index; message/index writes are atomic)
//                                (agent-to-agent message log; see lib/agentMessages.js)
//   insertCatalogFlag(row) listCatalogFlags() hasCatalogFlagAck(flagId, actorId) insertCatalogFlagAck(row)
//   insertControlledSubstance(row) lastControlledSubstanceHash()
//   listControlledSubstances({ afterSeq, limit, prescribedFrom, prescribedBefore })
//   listRecordRevisions({ collection, recordId, kind, afterSeq, limit }) -> one record's revisions of one kind in seq
//                                order, one bounded page (#196; served by the (collection, record_id, seq) index)
//   findControlledSubstances(entryIds) -> rows with those entry ids in seq order (#196; at most MAX_ID_LOOKUP ids,
//                                served by the unique entry_id index; the caller chunks larger lists)
//   (#140) insertSnapshot({ id, createdAt, trigger, patients, visits, clinicId, sha256, body }) listSnapshots() (metadata,
//                                id order, never bodies) getSnapshot(id) -> { ...metadata, body: Buffer } | null
//                                deleteSnapshot(id) quarantineSnapshot(id)   (gzip JSON bodies; see lib/backups.js)
//   getArchiveCheckpoint(scope, clinicId) -> { state, pendingBody, pendingSha256 } | null
//   putArchiveCheckpoint({ scope, clinicId, state, updatedAt }) putArchivePendingBody({ scope, clinicId, body, sha256, updatedAt })
//                                (archive journal per lane scope; see lib/archive/checkpoint.js)
//   insertAlert({ alert, severity, clinicId, at, details, delivery }) -> seq   listAlerts({ delivery, limit })
//   updateAlertDelivery(seq, { delivery, attempts, lastAttemptAt })   (alerts outbox; see lib/archive/alerts.js)
//   #139 durable session and workflow state (K5). table is one of STATE_TABLES; rows are { id, owner, data, expiresAt }
//   (expiresAt in ms since the epoch, data any JSON value). now = null means "any age"; otherwise only rows with
//   expiresAt > now are returned or taken. Takes and updates run in a write and are single use under its lock.
//   putState(table, row) (upsert, keeps its list position) getState(table, id, { now }) updateState(table, id, data) -> bool
//   takeState(table, id, { now, owner }) -> row | null   listState(table, { now, owner, limit, afterSeq }) (insertion order;
//                                #261: with afterSeq, only rows whose seq is greater, each row carrying its seq, for keyset paging)
//   countState(table, { now, owner }) deleteState(table, id) takeExpiredState(table, { now, limit }) -> rows
//   sweepState({ now }) -> deleted count (every state table except pending_approvals, which the approval gate
//   expires so its terminal is recorded, plus rate_windows)   hitRateWindow({ key, windowMs, now }) -> { count, resetAt }
//   (one atomic fixed-window upsert; a window at or past resetAt restarts at count 1)
//   stateStats(table, { now, groupBy, oldest }) -> { total, oldest, groups }   (#186 OBS-01)
//   one aggregate over the live rows (expires_at > now; now = null: any age): count(*), the minimum numeric
//   data[oldest] (null when no row has one) and counts by data[groupBy]. Fields come only from STATS_FIELDS.
//   #138 roster (there is deliberately NO delete operation: deactivate with active = false) and versioned catalog:
//   listVeterinarians() (position order) getVeterinarian(id) -> row | null insertVeterinarian(row)
//   updateVeterinarian(row, { expectedRevision }) -> bool (false when the stored revision differs; id never changes)
//   rows: { id, clinicId, name, specialty, staffId, deaRegistration, deaExpiresAt, active, revision, createdAt, updatedAt }
//   insertCatalogVersion({ catalogVersion, manifestHash, manifest, artifacts, diff, contentMeta, loadedAt, drugs,
//   controlledNames, extraLabel, exclusions }) (version and children in the caller's transaction; a version loads once)
//   getCatalogVersion(v) -> metadata | null  listCatalogVersions()  getCatalogContent(v) -> { drugs, controlledNames,
//   extraLabel, exclusions } | null (load order)  getActiveCatalog() -> { catalogVersion, activatedAt, activatedBy, seq } | null
//   setActiveCatalog({ catalogVersion, activatedAt, activatedBy, previousVersion, eventId }) -> activation seq (moves the
//   one pointer row and appends catalog_activations; an unknown version is rejected)  listCatalogActivations()
// writeDuringOpen(work) is an SQLite-only opening projection seam, never a domain port operation.
// Catalog flags, acknowledgements, audit events, controlled-substance rows and agent messages are append-only: adapters must reject UPDATE/DELETE of committed rows.

// #196 findControlledSubstances: a lookup by ids is bounded; a malformed or oversized list is refused, never truncated.
export const MAX_ID_LOOKUP = 500;
export function boundedIds(ids) {
  if (!Array.isArray(ids) || ids.length > MAX_ID_LOOKUP || ids.some((id) => typeof id !== "string")) throw new TypeError(`Look up 0 to ${MAX_ID_LOOKUP} string ids`);
  return [...new Set(ids)];
}

export const AUTHORITY_METHODS = Object.freeze(["ready", "read", "write", "probeWrite", "acquireLock", "close"]);

// #140 acquireLock arguments, validated identically by every adapter.
export const LOCK_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const LOCK_TTL = Object.freeze({ min: 1000, max: 3600000, default: 60000 });
export function validateLockRequest(name, { ttlMs = LOCK_TTL.default } = {}) {
  if (typeof name !== "string" || !LOCK_NAME.test(name)) throw new TypeError("Invalid lock name");
  if (!Number.isSafeInteger(ttlMs) || ttlMs < LOCK_TTL.min || ttlMs > LOCK_TTL.max) throw new TypeError(`ttlMs must be an integer from ${LOCK_TTL.min} to ${LOCK_TTL.max}`);
  return { name, ttlMs };
}

export function assertAuthorityPort(authority) {
  for (const method of AUTHORITY_METHODS) {
    if (typeof authority?.[method] !== "function") throw new Error(`Storage authority is missing ${method}()`);
  }
  return authority;
}

// This inventory is also the shared contract coverage gate for future adapters.
export const AUTHORITY_TX_METHODS = Object.freeze([
  "listRecords", "getRecord", "putRecord", "deleteRecord", "replaceCollection",
  "insertRevision", "findRevision", "listRevisions", "listRecordRevisions", "maxRevisionSeq", "latestRevisionSeq",
  "insertEvent", "findEventByRequest", "getEvent", "listEvents", "eventStats",
  "getRequest", "putRequest", "getLease", "putLease", "listLeases",
  "getImportRow", "putImportRow", "importRowCount",
  "agentHopWritesReady", "insertAgentMessage", "lastAgentMessageHash", "listAgentMessages",
  // #54 agent conversation index (derived, mutable) and filtered message reads.
  "listFilteredAgentMessages", "agentConversationContext", "upsertAgentConversation",
  "agentConversationsNeedRebuild", "listAgentConversations",
  "insertControlledSubstance", "lastControlledSubstanceHash", "listControlledSubstances", "findControlledSubstances",
  "insertCatalogFlag", "listCatalogFlags", "hasCatalogFlagAck", "insertCatalogFlagAck",
  "getMeta", "setMeta", "quickCheck",
  // #140 snapshots, archive checkpoints and the alerts outbox.
  "insertSnapshot", "listSnapshots", "getSnapshot", "deleteSnapshot", "quarantineSnapshot",
  // #222: every photo operation takes a clinic key. Detachment removes only the active link.
  "insertPhotoBlob", "getPhotoBlob", "insertPhotoAttachment", "setPhotoAttachmentActive", "getPhotoAttachment", "listPhotoAttachments",
  "getArchiveCheckpoint", "putArchiveCheckpoint", "putArchivePendingBody",
  "insertAlert", "listAlerts", "updateAlertDelivery",
  // #139 durable session and workflow state.
  "putState", "getState", "updateState", "takeState", "listState", "countState", "stateStats", "deleteState",
  "takeExpiredState", "sweepState", "hitRateWindow",
  // #178 HA-02 (K2) transaction time.
  "now",
  // #138 roster and versioned catalog.
  "listVeterinarians", "getVeterinarian", "insertVeterinarian", "updateVeterinarian",
  "getCatalogVersion", "listCatalogVersions", "insertCatalogVersion", "getCatalogContent",
  "getActiveCatalog", "setActiveCatalog", "listCatalogActivations",
]);

// #139 (K5): the durable-state tables. Adapters accept only these names, so no caller value reaches SQL.
export const STATE_TABLES = Object.freeze(["oidc_states", "staff_sessions", "chat_sessions", "pending_intakes", "pending_approvals", "proposal_outcomes",
  "agent_jobs", // MA-15
  "agent_rerun_receipts", // #258: expiring staff Re-run windows
  "chat_transcripts"]); // #180 HA-04: typed conversation handover (lib/chatTranscripts.js); PostgreSQL migration 007
// #186: the JSON fields stateStats may group by or take the minimum of; never interpolated from input.
export const STATS_FIELDS = Object.freeze({ groupBy: Object.freeze(["status"]), oldest: Object.freeze(["proposedAt", "queuedAt"]) });
export function statsFields({ groupBy = null, oldest = null } = {}) {
  if (groupBy !== null && !STATS_FIELDS.groupBy.includes(groupBy)) throw new Error("Unknown durable state stats field");
  if (oldest !== null && !STATS_FIELDS.oldest.includes(oldest)) throw new Error("Unknown durable state stats field");
  return { groupBy, oldest };
}
// #186: { total, oldest, groups } from the GROUP BY rows (grp, n, oldest) of either adapter.
export function statsOf(rows, groupBy) {
  let total = 0;
  let oldest = null;
  const groups = {};
  for (const row of rows) {
    const n = Number(row.n);
    total += n;
    if (row.oldest !== null && row.oldest !== undefined && (oldest === null || Number(row.oldest) < oldest)) oldest = Number(row.oldest);
    if (groupBy) groups[row.grp === null || row.grp === undefined ? "null" : String(row.grp)] = n;
  }
  return { total, oldest, groups };
}
export function stateTable(table) {
  if (!STATE_TABLES.includes(table)) throw new Error("Unknown durable state table");
  return table;
}

export function assertTransactionPort(tx) {
  for (const method of AUTHORITY_TX_METHODS) {
    if (typeof tx?.[method] !== "function") throw new Error(`Storage transaction is missing ${method}()`);
  }
  return tx;
}
