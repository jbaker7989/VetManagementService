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
//   #139 durable session and workflow state (K5). table is one of STATE_TABLES; rows are { id, owner, data, expiresAt }
//   (expiresAt in ms since the epoch, data any JSON value). now = null means "any age"; otherwise only rows with
//   expiresAt > now are returned or taken. Takes and updates run in a write and are single use under its lock.
//   putState(table, row) (upsert, keeps its list position) getState(table, id, { now }) updateState(table, id, data) -> bool
//   takeState(table, id, { now, owner }) -> row | null   listState(table, { now, owner, limit }) (insertion order)
//   countState(table, { now, owner }) deleteState(table, id) takeExpiredState(table, { now, limit }) -> rows
//   sweepState({ now }) -> deleted count (every state table except pending_approvals, which the approval gate
//   expires so its terminal is recorded, plus rate_windows)   hitRateWindow({ key, windowMs, now }) -> { count, resetAt }
//   (one atomic fixed-window upsert; a window at or past resetAt restarts at count 1)
// writeDuringOpen(work) is an SQLite-only opening projection seam, never a domain port operation.
// Catalog flags, acknowledgements, audit events, controlled-substance rows and agent messages are append-only: adapters must reject UPDATE/DELETE of committed rows.

export const AUTHORITY_METHODS = Object.freeze(["ready", "read", "write", "probeWrite", "close"]);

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
  // #139 durable session and workflow state.
  "putState", "getState", "updateState", "takeState", "listState", "countState", "deleteState",
  "takeExpiredState", "sweepState", "hitRateWindow",
]);

// #139 (K5): the durable-state tables. Adapters accept only these names, so no caller value reaches SQL.
export const STATE_TABLES = Object.freeze(["oidc_states", "staff_sessions", "chat_sessions", "pending_intakes", "pending_approvals", "proposal_outcomes"]);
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
