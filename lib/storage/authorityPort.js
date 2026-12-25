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
// Transaction handle (tx) operations ALL return promises (including failures). Callbacks await
// every operation before returning. Handles expire when their callback completes. read/write
// callbacks may await arbitrary work; no other operation on this authority may interleave.
// Nested authority calls reject promptly; reuse the current tx instead. Lease transaction
// handles exposed by createStore follow the same async rule.
// Transaction handle (tx) operations, all executed inside the surrounding transaction:
//   listRecords(collection) getRecord(collection, id) putRecord(collection, record) deleteRecord(collection, id)
//   replaceCollection(collection, records) insertRevision(revision) findRevision(id, kinds) listRevisions({ kinds, afterSeq }) maxRevisionSeq()
//   insertEvent(event, fingerprint) -> committed event with sequence   findEventByRequest(requestId, action)
//   getEvent(eventId) listEvents({ afterSequence, throughSequence, order, limit, action, requestId }) eventStats()
//                                listEvents order "asc" (default): sequence > afterSequence, ascending. order "desc" (#37):
//                                afterSequence < sequence <= throughSequence, newest first. Both bounded by limit and served
//                                from the sequence index (never a full read and reverse).
//   getRequest(requestId) putRequest(row) getMeta(key) setMeta(key, value) quickCheck()
//   getLease(kind, key) putLease({ kind, key, owner, fence, expiresAt, state })
//   listLeases({ kind, state, expiresAtOrBefore, limit })   (#17 additive lease/claim table; see lib/leases.js)
//   getImportRow(rowKey) putImportRow(row) importRowCount()   (#21 additive legacy history import ledger)
//   insertAgentMessage(row) lastAgentMessageHash() listAgentMessages({ conversationId, afterSeq, limit })
//   agentConversationContext(runId) upsertAgentConversation(row) agentConversationsNeedRebuild()
//   listAgentConversations({ filters, before, limit }) listFilteredAgentMessages({ conversationId, filters, afterSeq, limit })
//                                (mutable derived agent_conversations index; message/index writes are atomic)
//                                (agent-to-agent message log; see lib/agentMessages.js)
//   insertCatalogFlag(row) listCatalogFlags() hasCatalogFlagAck(flagId, actorId) insertCatalogFlagAck(row)
//   insertControlledSubstance(row) lastControlledSubstanceHash()
//   listControlledSubstances({ afterSeq, limit, prescribedFrom, prescribedBefore })
//   (#140) insertSnapshot({ id, createdAt, trigger, patients, visits, clinicId, sha256, body }) listSnapshots() (metadata,
//                                id order, never bodies) getSnapshot(id) -> { ...metadata, body: Buffer } | null
//                                deleteSnapshot(id) quarantineSnapshot(id)   (gzip JSON bodies; see lib/backups.js)
//   getArchiveCheckpoint(scope, clinicId) -> { state, pendingBody, pendingSha256 } | null
//   putArchiveCheckpoint({ scope, clinicId, state, updatedAt }) putArchivePendingBody({ scope, clinicId, body, sha256, updatedAt })
//                                (archive journal per lane scope; see lib/archive/checkpoint.js)
//   insertAlert({ alert, severity, clinicId, at, details, delivery }) -> seq   listAlerts({ delivery, limit })
//   updateAlertDelivery(seq, { delivery, attempts, lastAttemptAt })   (alerts outbox; see lib/archive/alerts.js)
// writeDuringOpen(work) is an SQLite-only opening projection seam, never a domain port operation.
// Catalog flags, acknowledgements, audit events, controlled-substance rows and agent messages are append-only: adapters must reject UPDATE/DELETE of committed rows.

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
  "insertRevision", "findRevision", "listRevisions", "maxRevisionSeq",
  "insertEvent", "findEventByRequest", "getEvent", "listEvents", "eventStats",
  "getRequest", "putRequest", "getLease", "putLease", "listLeases",
  "getImportRow", "putImportRow", "importRowCount",
  "insertAgentMessage", "lastAgentMessageHash", "listAgentMessages",
  // #54 agent conversation index (derived, mutable) and filtered message reads.
  "listFilteredAgentMessages", "agentConversationContext", "upsertAgentConversation",
  "agentConversationsNeedRebuild", "listAgentConversations",
  "insertControlledSubstance", "lastControlledSubstanceHash", "listControlledSubstances",
  "insertCatalogFlag", "listCatalogFlags", "hasCatalogFlagAck", "insertCatalogFlagAck",
  "getMeta", "setMeta", "quickCheck",
  // #140 snapshots, archive checkpoints and the alerts outbox.
  "insertSnapshot", "listSnapshots", "getSnapshot", "deleteSnapshot", "quarantineSnapshot",
  "getArchiveCheckpoint", "putArchiveCheckpoint", "putArchivePendingBody",
  "insertAlert", "listAlerts", "updateAlertDelivery",
]);

export function assertTransactionPort(tx) {
  for (const method of AUTHORITY_TX_METHODS) {
    if (typeof tx?.[method] !== "function") throw new Error(`Storage transaction is missing ${method}()`);
  }
  return tx;
}
