// #17 persisted leases: pure rules shared by the store (lib/store.js leaseTransaction), workflow runs
// (MCP liveness) and the delivery outbox (exclusive attempt claims). See specs/006-aud-workflows/spec.md.
//
// A lease row { owner, fence, state, expiresAt } lives in the clinic's authority (SQLite or PostgreSQL). Expiry is
// decided under the write lock against the transaction's time, t.now() (#178 HA-02, K2; epoch ms): the database clock
// on PostgreSQL, so replicas whose host clocks disagree still agree on who holds a lease, and the host clock on SQLite
// (one host by design). Callers pass that time as `now`. An expired lease is dead: it is never renewed, so a recoverer
// that claims it cannot race a late heartbeat, and the fenced holder can no longer write.
// #179 HA-03: "schedule" leases arbitrate clinic-scoped scheduled work across replicas (lib/scheduledWork.js).
// #180 HA-04: "turn" leases hold a chat or intake session's one running agent turn across replicas (lib/turnLeases.js).
export const LEASE_KINDS = Object.freeze(["run", "delivery", "schedule", "turn"]);
export const LEASE_STATES = Object.freeze(["held", "released", "recovered"]);
export const MIN_LEASE_MS = 50;
export const MAX_LEASE_MS = 10 * 60 * 1000;
export const DEFAULT_RUN_LEASE_MS = 30_000;
export const DEFAULT_DELIVERY_LEASE_MS = 60_000;
export const DEFAULT_TURN_LEASE_MS = 30_000;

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

// #179 HA-03: scheduled-work tick decisions (pure; lib/scheduledWork.js applies them inside one write transaction).
// Transaction time (t.now(), the database clock on PostgreSQL) is divided into slots of intervalMs aligned to the
// epoch: slot k is [k*intervalMs, (k+1)*intervalMs). A claim on a named schedule lease covers exactly the rest of
// the slot it was taken in (expiresAt = the slot's end), so at most one replica holds each slot, and the first
// eligible tick in the next slot, on any replica, takes it over without waiting for the previous holder. A
// replica that claimed a slot and stalls past its end is fenced (its lease is no longer live), so it cannot commit
// the effect of an interval that another replica may already own.
//   claim  no live claim for the current slot: take it (fence + 1)
//   skip   this slot is already claimed (by any replica, including this one): no scheduled side effects
export const slotOf = (now, intervalMs) => Math.floor(now / intervalMs);
export const slotEnd = (now, intervalMs) => (slotOf(now, intervalMs) + 1) * intervalMs;

export function decideScheduledTick(row, now, intervalMs) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) throw new TypeError("intervalMs must be a positive integer");
  if (!Number.isFinite(now)) throw new TypeError("now must be epoch milliseconds");
  if (leaseStatus(row, now) === "live") return { action: "skip", reason: "claimed" };
  return { action: "claim", fence: (row?.fence ?? 0) + 1, expiresAt: slotEnd(now, intervalMs) };
}

// #180 HA-04: one agent turn per session. Decided on the transaction's time (t.now()) like every lease here.
//   busy   another turn's lease is live (on any replica): the route answers SESSION_BUSY
//   claim  absent, released, recovered or expired: take it with the next fence for ttlMs
export function decideTurnLease(row, now, ttlMs) {
  if (!Number.isFinite(now)) throw new TypeError("now must be epoch milliseconds");
  if (leaseStatus(row, now) === "live") return { action: "busy" };
  return { action: "claim", fence: (row?.fence ?? 0) + 1, expiresAt: now + ttlMs };
}
