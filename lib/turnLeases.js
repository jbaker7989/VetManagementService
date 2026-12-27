// #180 HA-04 (AC1): a chat or intake session runs one agent turn at a time across every replica.
//
// The turn lock is a durable lease row { kind: "turn", key: "<context>:<sessionId>" } in the clinic authority's leases
// table (lib/leases.js), decided on the transaction's clock (t.now(): the database clock on PostgreSQL, #178), so
// replicas whose host clocks disagree still agree on who holds a turn. The lease is per session CONTEXT, as MA-29
// decided: a session's chat and its text intake have separate model sessions, transcripts and turns, so a chat turn
// that waits minutes for an approval does not block intake. Two turns of the same context never run at once on any
// replica.
// Ordering  on PostgreSQL every write transaction first takes LOCK TABLE chain_heads IN EXCLUSIVE MODE
//           (lib/storage/postgresAuthority.js), so a side effect that passed fence(t) and a takeover of the same lease
//           are serialized: the takeover cannot commit while that transaction is open. SQLite has one writer.
// Cleanup   expired turn lease rows are deleted by the expired-state sweep (sweepState in both adapters).
//
// Acquire   one write transaction: the session row must exist and belong to the caller (owner), then the lease must
//           not be live (decideTurnLease). Busy resolves null (the route answers SESSION_BUSY); a session that is not
//           the caller's rejects with SESSION_UNAVAILABLE. Nothing about the turn is written before this succeeds.
// Renewal   every ttlMs/3 while the turn runs. A renewal that finds the lease taken over, released or expired marks the
//           handle lost and calls onLost once (the route aborts the model turn). A renewal that cannot reach the
//           database is retried at the next tick; if the lease expires meanwhile, the next renewal reports the loss.
// Fencing   fence(t) inside a caller's write transaction throws LEASE_FENCED unless this exact owner/fence still holds
//           a live lease. Every durable side effect of a turn commits through it: the transcript (lib/chatTranscripts.js)
//           and the approval gate's proposal insert (bindTurnFence/turnFenceOf: the run carries its fence, unserialized).
//           A stale turn that wakes after takeover therefore commits nothing; work committed while it held the lease
//           (a proposal already pending) is untouched.
// Release   idempotent; changes the row only while this handle still holds it, so a late release after expiry or
//           takeover never frees another replica's turn.
import crypto from "node:crypto";
import { DEFAULT_TURN_LEASE_MS, MIN_LEASE_MS, decideTurnLease, holds, validLeaseMs } from "./leases.js";
import { StorageError } from "./storage/errors.js";
import { createTurnLocks } from "./turnLocks.js";

export const TURN_KIND = "turn";
export const TURN_CONTEXTS = Object.freeze(["chat", "intake"]);
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

export const turnFenced = () => new StorageError("This turn was taken over by another server", { code: "LEASE_FENCED", status: 409 });
export const sessionUnavailable = () => new StorageError("Unknown or expired session", { code: "SESSION_UNAVAILABLE", status: 403 });
export const isTurnFenced = (error) => error?.code === "LEASE_FENCED";

export function turnLeaseKey(context, sessionId) {
  if (!TURN_CONTEXTS.includes(context)) throw new TypeError("Unknown turn context");
  if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) throw new TypeError("Invalid session id");
  return `${context}:${sessionId}`;
}

// The run object of a turn carries its fence for the approval gate. A WeakMap keeps it out of every serialized copy of
// the run (durable actions, audit events), so only the live turn's own run is fenced.
const fences = new WeakMap();
export function bindTurnFence(run, handle) {
  if (run && typeof run === "object" && handle?.fence) fences.set(run, (t) => handle.fence(t));
  return run;
}
export const turnFenceOf = (run) => (run && typeof run === "object" ? fences.get(run) ?? null : null);

export function createTurnLeases({ authority, ttlMs = DEFAULT_TURN_LEASE_MS, timers = { setInterval, clearInterval }, diagnostics = () => {} } = {}) {
  if (typeof authority?.write !== "function") throw new Error("Turn leases need the clinic storage authority");
  if (!validLeaseMs(ttlMs)) throw new TypeError("Turn lease duration must be an integer between 50 and 600000 milliseconds");
  const renewEveryMs = Math.max(Math.floor(MIN_LEASE_MS / 2), Math.floor(ttlMs / 3));

  async function acquire(context, sessionId, { owner, onLost } = {}) {
    const key = turnLeaseKey(context, sessionId);
    const lease = await authority.write(async (t) => {
      const now = await t.now();
      // Ownership in the same transaction. Expiry is the session registry's own decision (its clock), already made
      // by the route's activeSession check, so only the owner is compared here.
      if (owner !== undefined) {
        const session = await t.getState("chat_sessions", sessionId);
        if (!session || session.owner !== owner) throw sessionUnavailable();
      }
      const decision = decideTurnLease(await t.getLease(TURN_KIND, key), now, ttlMs);
      if (decision.action !== "claim") return null;
      const row = { kind: TURN_KIND, key, owner: crypto.randomUUID(), fence: decision.fence, expiresAt: decision.expiresAt, state: "held" };
      await t.putLease(row);
      return { kind: TURN_KIND, key, owner: row.owner, fence: row.fence, expiresAt: row.expiresAt };
    });
    if (!lease) return null;

    let timer = null;
    let lost = false;
    let released = false;
    const stopRenewing = () => { if (timer !== null) { timers.clearInterval(timer); timer = null; } };
    const markLost = () => {
      if (lost) return;
      lost = true;
      stopRenewing();
      try { onLost?.(); } catch { /* the route's abort never breaks the lease bookkeeping */ }
    };
    const check = async (t) => {
      if (!holds(await t.getLease(TURN_KIND, key), lease, await t.now())) throw turnFenced();
    };
    const handle = {
      lease,
      get lost() { return lost; },
      async fence(t) {
        if (lost || released) throw turnFenced();
        if (t) return await check(t);
        return await authority.write((tx) => check(tx));
      },
      async renew() {
        if (lost || released) return false;
        try {
          const kept = await authority.write(async (t) => {
            const now = await t.now();
            const row = await t.getLease(TURN_KIND, key);
            if (!holds(row, lease, now)) return false;
            lease.expiresAt = now + ttlMs;
            await t.putLease({ ...row, kind: TURN_KIND, key, expiresAt: lease.expiresAt });
            return true;
          });
          if (!kept) markLost();
          return kept;
        } catch {
          diagnostics("turn lease: renewal failed (storage_unavailable)");
          return false; // retried at the next tick; an expiry meanwhile is reported then
        }
      },
      stopRenewing,
      async release() {
        if (released) return false;
        released = true;
        stopRenewing();
        try {
          return await authority.write(async (t) => {
            const row = await t.getLease(TURN_KIND, key);
            if (!holds(row, lease, await t.now())) return false;
            await t.putLease({ ...row, kind: TURN_KIND, key, state: "released" });
            return true;
          });
        } catch {
          diagnostics("turn lease: release failed (storage_unavailable)");
          return false; // the lease expires on its own after ttlMs
        }
      },
    };
    timer = timers.setInterval(() => handle.renew(), renewEveryMs);
    timer?.unref?.();
    return handle;
  }

  return { durable: true, ttlMs, acquire };
}

// Authority-less app doubles and evaluation runs: the in-process MA-29 lock behind the same async handle interface.
export function createMemoryTurnLeases() {
  const locks = createTurnLocks();
  return {
    durable: false,
    async acquire(context, sessionId) {
      turnLeaseKey(context, sessionId);
      const release = locks.acquire(context, sessionId);
      if (!release) return null;
      let done = false;
      return { lease: null, lost: false, async fence() {}, async renew() { return true; }, stopRenewing() {},
        async release() { if (done) return false; done = true; release(); return true; } };
    },
  };
}
