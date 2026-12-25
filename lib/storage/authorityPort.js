// The authority port: the ONLY interface lib/store.js uses to reach durable clinical storage.
// The default adapter is lib/storage/sqliteAuthority.js (Node 24 node:sqlite, one file per clinic
// volume). A managed SQL adapter (for example PostgreSQL) can implement the same port later
// without changing domain callers of createStore.
//
// Port contract (all methods async):
//   ready()                      open, migrate legacy input once, repair projections; throws StorageError
//   read(work)                   run work(tx) against a consistent committed snapshot
//   write(work, hooks?)          run work(tx) in ONE serializable transaction (SQLite: BEGIN IMMEDIATE);
//                                hooks.beforeCommit/afterCommit are fault-injection seams for crash tests
//   probeWrite()                 prove the authority can currently take a write lock and write, then roll back
//   close()
// Transaction handle (tx) operations, all executed inside the surrounding transaction:
//   listRecords(collection) getRecord(collection, id) putRecord(collection, record)
//   replaceCollection(collection, records) insertRevision(revision) findRevision(id) listRevisions({ kinds })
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
// Catalog flags, acknowledgements, audit events and agent messages are append-only: adapters must reject UPDATE/DELETE of committed rows.

export const AUTHORITY_METHODS = Object.freeze(["ready", "read", "write", "probeWrite", "close"]);

export function assertAuthorityPort(authority) {
  for (const method of AUTHORITY_METHODS) {
    if (typeof authority?.[method] !== "function") throw new Error(`Storage authority is missing ${method}()`);
  }
  return authority;
}
