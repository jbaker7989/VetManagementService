// #17 persisted leases: pure rules shared by the store (lib/store.js leaseTransaction), workflow runs
// (MCP liveness) and the delivery outbox (exclusive attempt claims). See specs/006-aud-workflows/spec.md.
//
// A lease row { owner, fence, state, expiresAt } lives in the clinic's authority (SQLite or PostgreSQL). Expiry is
// decided under the write lock against the transaction's time, t.now() (#178 HA-02, K2; epoch ms): the database clock
// on PostgreSQL, so replicas whose host clocks disagree still agree on who holds a lease, and the host clock on SQLite
// (one host by design). Callers pass that time as `now`. An expired lease is dead: it is never renewed, so a recoverer
// that claims it cannot race a late heartbeat, and the fenced holder can no longer write.
export const LEASE_KINDS = Object.freeze(["run", "delivery"]);
export const LEASE_STATES = Object.freeze(["held", "released", "recovered"]);
export const MIN_LEASE_MS = 50;
export const MAX_LEASE_MS = 10 * 60 * 1000;
export const DEFAULT_RUN_LEASE_MS = 30_000;
export const DEFAULT_DELIVERY_LEASE_MS = 60_000;

export function validLeaseMs(value) {
  return Number.isSafeInteger(value) && value >= MIN_LEASE_MS && value <= MAX_LEASE_MS;
}

// Parses an operator/test override; anything invalid falls back to the documented default.
export function leaseMsFrom(raw, fallback) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const value = Number(raw);
  if (!validLeaseMs(value)) throw new Error("Workflow lease duration must be an integer between 50 and 600000 milliseconds");
  return value;
}

export function leaseStatus(row, now) {
  if (!row) return "absent";
  if (row.state === "held") return row.expiresAt > now ? "live" : "expired";
  return row.state;
}

// The caller still holds exactly this lease (same owner and fence) and it has not expired.
export function holds(row, lease, now) {
  return Boolean(row && lease && row.owner === lease.owner && row.fence === lease.fence && leaseStatus(row, now) === "live");
}

// What a deliver() call may do, given the operation's lease and its delivery plan (planDelivery).
//   busy        another owner's live claim: never call the transport
//   unresolved  an attempt has no outcome yet: record it unknown first (only once its lease is not live)
//   done        every recipient is delivered
//   exhausted   no attempts left
//   attempt     claim the lease and start the next attempt
export function decideDeliveryClaim({ lease, plan, maxAttempts = 20 }) {
  if (lease === "live") return "busy";
  if (plan.openAttempts?.length) return "unresolved";
  if (plan.status === "delivered") return "done";
  if (plan.nextAttempt > maxAttempts) return "exhausted";
  return "attempt";
}
