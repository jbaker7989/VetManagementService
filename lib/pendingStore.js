import crypto from "node:crypto";
import { createMemoryState } from "./durableState.js";

// Holds items server-side (previewed intakes, agent-proposed changes) until
// staff decide on them. Entries are single-use, expire, and only the session
// that created one can claim it. A session may hold at most maxPerSession.
// #139: entries live in a durable-state table (pending_intakes, or pending_approvals for the approval gate), so they
// survive a restart and are single use across every replica. Items must be plain JSON. All methods are async.
export function createPendingStore({ ttlMs = 10 * 60 * 1000, maxPerSession = Infinity, state, table = "pending_intakes", now = Date.now } = {}) {
  state ??= createMemoryState({ now });
  // #232: a pending approval's expiry claim is kept beside its item, never inside it.
  const entry = (row) => {
    const { expiryClaim, ...item } = row.data ?? {};
    return { id: row.id, sessionId: row.owner, item: row.data && typeof row.data === "object" && !Array.isArray(row.data) ? item : row.data,
      expiresAt: row.expiresAt, ...(expiryClaim ? { expiryClaim } : {}) };
  };
  return {
    // Returns the new id, or null when the session is at its cap.
    // #180 HA-04: guard(t) (a turn lease fence) is checked inside the insert's own transaction.
    async add(sessionId, item, { ttl = ttlMs, id = crypto.randomUUID(), guard } = {}) {
      const added = await state.addCapped(table, { id, owner: sessionId, data: item, expiresAt: now() + ttl }, { max: maxPerSession, ...(guard ? { guard } : {}) });
      return added ? id : null;
    },
    // Rewrites an entry that still exists; never recreates one another process already took.
    async replace(id, item, options) {
      return state.update(table, id, item, options);
    },
    async get(id) {
      const row = typeof id === "string" ? await state.get(table, id) : null;
      return row ? entry(row) : null;
    },
    async list(sessionId, { anyAge = false } = {}) {
      return (await state.list(table, { owner: sessionId, anyAge })).map((row) => ({ id: row.id, item: row.data }));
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
    // #232: fenced expiry claims (see lib/durableState.js). Entries carry expiryClaim with its token.
    async claimExpired({ limit = 100, leaseMs, id, anyAge = false } = {}) {
      return (await state.claimExpired(table, { limit, leaseMs, ...(id === undefined ? {} : { id, anyAge }) })).map(entry);
    },
    finishExpired: (id, token) => state.finishExpired(table, id, token),
    releaseExpired: (id, token, reason) => state.releaseExpired(table, id, token, { reason }),
  };
}
