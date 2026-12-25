import crypto from "node:crypto";
import { createMemoryState } from "./durableState.js";

// Holds items server-side (previewed intakes, agent-proposed changes) until
// staff decide on them. Entries are single-use, expire, and only the session
// that created one can claim it. A session may hold at most maxPerSession.
// #139: entries live in a durable-state table (pending_intakes, or pending_approvals for the approval gate), so they
// survive a restart and are single use across every replica. Items must be plain JSON. All methods are async.
export function createPendingStore({ ttlMs = 10 * 60 * 1000, maxPerSession = Infinity, state, table = "pending_intakes", now = Date.now } = {}) {
  state ??= createMemoryState({ now });
  const entry = (row) => ({ id: row.id, sessionId: row.owner, item: row.data, expiresAt: row.expiresAt });
  return {
    // Returns the new id, or null when the session is at its cap.
    async add(sessionId, item, { ttl = ttlMs } = {}) {
      const id = crypto.randomUUID();
      const added = await state.addCapped(table, { id, owner: sessionId, data: item, expiresAt: now() + ttl }, { max: maxPerSession });
      return added ? id : null;
    },
    // Rewrites an entry that still exists; never recreates one another process already took.
    async replace(id, item) {
      return state.update(table, id, item);
    },
    async get(id) {
      const row = typeof id === "string" ? await state.get(table, id) : null;
      return row ? entry(row) : null;
    },
    async list(sessionId) {
      return (await state.list(table, { owner: sessionId })).map((row) => ({ id: row.id, item: row.data }));
    },
    // canReview may be async. includeExpired also lists entries past their TTL that nobody has taken yet.
    async listMatching(canReview, { includeExpired = false } = {}) {
      const rows = await state.list(table, { anyAge: includeExpired });
      const allowed = await Promise.all(rows.map((row) => canReview(row.owner)));
      return rows.filter((_, index) => allowed[index]).map(entry);
    },
    async sessionFor(id, canReview) {
      const found = await this.get(id);
      return found && await canReview(found.sessionId) ? found.sessionId : null;
    },
    // anyAge also takes an entry past its TTL (the owner's own expiry handling).
    async take(sessionId, id, { anyAge = false } = {}) {
      if (typeof id !== "string") return null;
      return (await state.take(table, id, { owner: sessionId, anyAge }))?.data ?? null;
    },
    async takeExpired({ limit = 100 } = {}) {
      return (await state.takeExpired(table, { limit })).map(entry);
    },
  };
}
