// #179 HA-03: clinic-scoped scheduled work runs once per interval across replicas.
//
// Each named job (SCHEDULED_WORK) has its own durable lease row { kind: "schedule", key: "<clinic>:<name>" } in the
// clinic authority's leases table. Every replica checks each job CHECKS_PER_INTERVAL times per interval; a check is
// one write transaction that reads the row and decides, on the transaction's clock (t.now(): the database clock on
// PostgreSQL, so replicas with skewed host clocks agree), whether the current interval slot is still unclaimed
// (lib/leases.js decideScheduledTick). Exactly one check per slot wins the claim; every other check (on any replica)
// skips and has no scheduled side effect.
//
// Ownership  the claim { owner, fence } belongs to the one tick that took it; owners are random per claim, so a
//            replica holds no lease between ticks and there is nothing to hand over on shutdown.
// Expiry     a claim expires at the end of its slot. The first check in the next slot, on any live replica, claims
//            it, so a lost holder (crash, pause, partition) is replaced within one interval.
// Fencing    the fence increments on every claim. Work commits its durable effect only while its claim is still
//            live: fence(t, claim) inside the effect's own write transaction (snapshots, audit evidence), or
//            check(claim) at each retry/effect boundary of multi-step work whose steps already arbitrate their own
//            rows (expired-work sweeps, catalog flags). A stalled holder that returns after expiry is fenced
//            (LEASE_FENCED) and commits nothing further.
// Binding    before() (the clinic binding check) runs ahead of every claim; until it succeeds no lease is taken and
//            no work runs (fail closed), including the first scheduled snapshot after startup.
// Errors     a failed claim (database unavailable) runs nothing and is retried on the next check; a failed job
//            keeps its claim, so the slot is not retried by another replica (the next slot is).
// Start/stop every() schedules checks with unref()'d timers; stop() clears them and waits for in-flight ticks, so
//            shutdown can take its explicit (unleased) shutdown snapshot after scheduled work has stopped.
import crypto from "node:crypto";
import { decideScheduledTick, holds } from "./leases.js";
import { StorageError } from "./storage/errors.js";
import { logHiddenError } from "./publicError.js";

export const SCHEDULE_KIND = "schedule";
export const SCHEDULED_WORK = Object.freeze(["scheduled-snapshot", "expired-sweep", "catalog-refresh"]);
export const CHECKS_PER_INTERVAL = 4;
const UNBOUND_CLINIC = "unbound";

export const scheduleFenced = () => new StorageError("The scheduled work lease is no longer held", { code: "LEASE_FENCED", status: 409 });
export const isFenced = (error) => error?.code === "LEASE_FENCED";

export function scheduleLeaseKey(clinicId, name) {
  if (!SCHEDULED_WORK.includes(name)) throw new TypeError("Unknown scheduled work");
  if (clinicId !== null && clinicId !== undefined && !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(clinicId)) throw new TypeError("Invalid clinic id");
  return `${clinicId || UNBOUND_CLINIC}:${name}`;
}

export const checkEveryMs = (intervalMs) => Math.max(1, Math.floor(intervalMs / CHECKS_PER_INTERVAL));

// The catalog refresh check's winner first moves this process's active-catalog pointer to the database's version
// (without flag processing), then confirms its claim, then processes the durable flags for that version.
export function catalogRefreshJob({ check, syncPointer, processFlags }) {
  return async (claim) => {
    await syncPointer();
    await check(claim);
    await processFlags();
  };
}

export function createScheduler({ authority, clinicId = null, before = async () => {}, diagnostics = () => {}, timers = { setInterval, clearInterval } } = {}) {
  if (typeof authority?.write !== "function") throw new Error("Scheduled work needs the clinic storage authority");
  const intervals = new Set();
  const inFlight = new Map();
  let stopped = false;

  // One write transaction: read the named lease, decide on transaction time, and take the slot or skip.
  async function claim(name, intervalMs) {
    const key = scheduleLeaseKey(clinicId, name);
    return await authority.write(async (t) => {
      const now = await t.now();
      const decision = decideScheduledTick(await t.getLease(SCHEDULE_KIND, key), now, intervalMs);
      if (decision.action !== "claim") return null;
      const lease = { kind: SCHEDULE_KIND, key, owner: crypto.randomUUID(), fence: decision.fence, expiresAt: decision.expiresAt, state: "held" };
      await t.putLease(lease);
      return { kind: lease.kind, key, owner: lease.owner, fence: lease.fence, expiresAt: lease.expiresAt, name };
    });
  }

  // Inside the caller's write transaction t: throws LEASE_FENCED unless the claim is still the live holder.
  async function fence(t, lease) {
    if (!holds(await t.getLease(SCHEDULE_KIND, lease.key), lease, await t.now())) throw scheduleFenced();
  }
  const check = (lease) => authority.write((t) => fence(t, lease));

  // Runs work(claim) only when this tick wins the slot. Resolves { status: "ran" | "skipped" | "fenced" }; a claim or
  // work failure rejects (the caller logs it).
  async function tick(name, intervalMs, work) {
    if (stopped) return { status: "skipped", reason: "stopped" };
    if (inFlight.has(name)) return { status: "skipped", reason: "running" };
    const run = (async () => {
      await before(); // fail closed: an unverified clinic binding takes no lease and runs nothing
      const lease = await claim(name, intervalMs);
      if (!lease) return { status: "skipped", reason: "claimed" };
      try {
        await work(lease);
        return { status: "ran", lease };
      } catch (error) {
        if (isFenced(error)) {
          diagnostics(`scheduled work: ${name} fenced (its interval expired before it committed)`);
          return { status: "fenced", lease };
        }
        throw error;
      }
    })();
    inFlight.set(name, run);
    try { return await run; } finally { inFlight.delete(name); }
  }

  function every(name, intervalMs, work, {
    onError = (error) => logHiddenError(error, { context: `scheduled work: ${name} failed`, log: diagnostics }),
  } = {}) {
    scheduleLeaseKey(clinicId, name);
    const handle = timers.setInterval(() => { tick(name, intervalMs, work).catch(onError); }, checkEveryMs(intervalMs));
    handle?.unref?.();
    intervals.add(handle);
    return handle;
  }

  async function stop() {
    stopped = true;
    for (const handle of intervals) timers.clearInterval(handle);
    intervals.clear();
    await Promise.allSettled([...inFlight.values()]);
  }

  return { claim, fence, check, tick, every, stop, get stopped() { return stopped; } };
}
