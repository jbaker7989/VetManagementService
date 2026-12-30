// #139 DB-06 (K5): the small store interface behind every piece of session and workflow state that used to live in
// process memory (OIDC states and staff sessions, the chat session registry, pending uploads, pending approvals,
// integration-proposal outcomes and rate-limit windows).
//
// createDurableState({ authority }) keeps it in the clinic authority (SQLite or PostgreSQL), so it survives a restart
// and is shared by every replica. Each call is one authority transaction; takes and capped adds are single use
// under the authority's write lock. createMemoryState() is the same async interface in process memory, for injected
// test doubles and evaluation runs that have no authority. Rows are { id, owner, data, expiresAt } (ms epoch);
// data must be plain JSON. Expired rows are never returned and are removed by sweep() (pending approvals excepted:
// the approval gate claims them with claimExpired() so their terminal is recorded).
import crypto from "node:crypto";
import { STATE_TABLES, stateTable } from "./storage/authorityPort.js";

// #232: the approval expiry claim. An expired pending approval is no longer deleted when its expiry is decided. The
// deciding transaction marks the row with a fenced claim in its data (expiryClaim) and makes it due at once, so it is
// never approvable, listable or taken again, while restart recovery still sees it as live work. Only the holder of
// the current token may finish it (delete the row, after the terminal is durable) or release it after a failed
// attempt (failures and lastFailure stay on the row for operators; the next sweep retries). A claim whose lease
// lapsed (its sweeper stopped) can be claimed again; claimedAt keeps the original decision time. Additive: rows
// written before #232 have no claim and are claimed like any other expired row.
const EXPIRY_TABLE = "pending_approvals";
const FAILURE_CODE = /^[a-z_]{1,40}$/;
const isClaimed = (row) => Boolean(row?.data?.expiryClaim);
function checkExpiryTable(table) {
  if (stateTable(table) !== EXPIRY_TABLE) throw new TypeError("Expiry claims are only for pending approvals");
}
function checkLease(leaseMs) {
  if (!Number.isFinite(leaseMs) || leaseMs <= 0) throw new TypeError("Expiry claim lease must be a positive number of ms");
}
// Due (or forced, anyAge) and not held by a live claim.
function claimable(row, time, anyAge) {
  if (!row || (!anyAge && row.expiresAt > time)) return false;
  const claim = row.data?.expiryClaim;
  return !claim || claim.token === null || claim.leaseUntil <= time;
}
function claimed(row, time, leaseMs) {
  const prior = row.data?.expiryClaim;
  return { ...row, expiresAt: Math.min(row.expiresAt, time), data: { ...row.data, expiryClaim: {
    claimedAt: prior?.claimedAt ?? time, attempts: (prior?.attempts ?? 0) + 1, failures: prior?.failures ?? 0,
    lastFailure: prior?.lastFailure ?? null, token: crypto.randomUUID(), leaseUntil: time + leaseMs,
  } } };
}
function released(row, time, reason) {
  const claim = row.data.expiryClaim;
  return { ...row, data: { ...row.data, expiryClaim: { ...claim, token: null, leaseUntil: time, failures: claim.failures + 1,
    lastFailure: FAILURE_CODE.test(reason ?? "") ? reason : "error" } } };
}
const holds = (row, token) => typeof token === "string" && row?.data?.expiryClaim?.token === token;

// #178 HA-02 (validation F2): a row's deadline is given explicitly.
// - ttlMs: relative; expires ttlMs after the transaction's time (the database clock on PostgreSQL).
// - notAfter: an absolute epoch-ms deadline (for example a signed token's exp); stored as-is, never rebased.
// Both together expire at whichever comes first. A bare expiresAt (legacy: now() + ttl on the caller's clock) is
// handed to legacy(). ttlMs and notAfter are not stored.
function deadlineOf(row, time, legacy) {
  if (!row) return row;
  const { ttlMs, notAfter, ...rest } = row;
  if (ttlMs === undefined && notAfter === undefined) return Number.isFinite(rest.expiresAt) ? { ...rest, expiresAt: legacy() } : rest;
  for (const [name, value] of [["ttlMs", ttlMs], ["notAfter", notAfter]]) {
    if (value !== undefined && !Number.isFinite(value)) throw new TypeError(`Durable state ${name} must be a finite number of ms`);
  }
  const relative = ttlMs === undefined ? Infinity : time + ttlMs;
  return { ...rest, expiresAt: Math.min(relative, notAfter ?? Infinity) };
}

export function createDurableState({ authority, now = Date.now }) {
  if (typeof authority?.write !== "function" || typeof authority?.read !== "function") throw new Error("Durable state needs a storage authority");
  const read = (work) => authority.read(work);
  const write = (work) => authority.write(work);
  // #178 HA-02 (K2): on a database clock (PostgreSQL) every expiry and claim is decided on t.now() of the same
  // transaction, so replicas with skewed host clocks agree. SQLite keeps the injected host clock (one host by design).
  const databaseClock = authority.clockSource === "database";
  const at = async (t) => (databaseClock ? await t.now() : now());
  // Deadlines are explicit (see deadlineOf): ttlMs is relative to the transaction's clock, notAfter is absolute and
  // stored as-is. A bare expiresAt is a caller's own-clock deadline (now() + ttl) and keeps its remaining time.
  const rebase = (row, time) => deadlineOf(row, time, () => (databaseClock ? time + (row.expiresAt - now()) : row.expiresAt));
  return {
    durable: true,
    authority, // #180: lets a caller confirm two components share this authority (never used for direct writes)
    now,
    clockSource: databaseClock ? "database" : "host", // which clock clock() reads (#178)
    // The transaction time a decision would use right now (skew sampling, startup recovery).
    clock: () => read(async (t) => await at(t)),
    put: (table, row) => write(async (t) => { await t.putState(table, rebase(row, await at(t))); }),
    get: (table, id) => read(async (t) => await t.getState(table, id, { now: await at(t) })),
    update: (table, id, data) => write(async (t) => await t.updateState(table, id, data)),
    // #232: an internal (anyAge) take never steals a claimed expiry; a claimed row is already due for every other take.
    take: (table, id, { owner, anyAge = false } = {}) => write(async (t) => {
      if (anyAge && isClaimed(await t.getState(table, id))) return null;
      return await t.takeState(table, id, { now: anyAge ? null : await at(t), owner });
    }),
    list: (table, { owner, anyAge = false } = {}) => read(async (t) => await t.listState(table, { now: anyAge ? null : await at(t), owner })),
    count: (table, { owner } = {}) => read(async (t) => await t.countState(table, { now: await at(t), owner })),
    remove: (table, id) => write(async (t) => { await t.deleteState(table, id); }),
    takeExpired: (table, { limit = 100 } = {}) => write(async (t) => await t.takeExpiredState(table, { now: await at(t), limit })),
    // #232 (see EXPIRY_TABLE): claims up to limit due rows, or the one row id (anyAge: even before its deadline), in ONE
    // write transaction. Rows held by a live claim are skipped and move to the back of the queue. Returns claimed rows.
    claimExpired: (table, { limit = 100, leaseMs, id, anyAge = false } = {}) => {
      checkExpiryTable(table);
      checkLease(leaseMs);
      return write(async (t) => {
        const time = await at(t);
        if (id !== undefined) {
          const row = typeof id === "string" ? await t.getState(table, id) : null;
          if (!claimable(row, time, anyAge)) return [];
          const next = claimed(row, time, leaseMs);
          await t.putState(table, next);
          return [next];
        }
        const out = [];
        for (const row of await t.takeExpiredState(table, { now: time, limit })) {
          const next = claimable(row, time, false) ? claimed(row, time, leaseMs) : row;
          await t.putState(table, next);
          if (next !== row) out.push(next);
        }
        return out;
      });
    },
    // #232: the terminal is durable; removes the row if token still holds its claim.
    finishExpired: (table, id, token) => {
      checkExpiryTable(table);
      return write(async (t) => {
        if (!holds(await t.getState(table, id), token)) return false;
        await t.deleteState(table, id);
        return true;
      });
    },
    // #232: the attempt failed (reason: a closed code); keeps the claim, counted, for the next sweep.
    releaseExpired: (table, id, token, { reason } = {}) => {
      checkExpiryTable(table);
      return write(async (t) => {
        const row = await t.getState(table, id);
        if (!holds(row, token)) return false;
        await t.putState(table, released(row, await at(t), reason));
        return true;
      });
    },
    // Count and insert in ONE transaction, so concurrent processes cannot both pass a cap.
    // #180 HA-04: guard(t) runs first in the same transaction (a turn lease fence); if it throws, nothing is written.
    addCapped: (table, row, { max = Infinity, countOwner = row.owner, guard } = {}) => write(async (t) => {
      if (guard) await guard(t);
      const time = await at(t);
      if (Number.isFinite(max) && await t.countState(table, { now: time, owner: countOwner }) >= max) return false;
      await t.putState(table, rebase(row, time));
      return true;
    }),
    // Extends an unexpired row of this owner; false (and nothing written) when it is missing, expired or not theirs.
    touch: (table, id, { owner, expiresAt, ttlMs, notAfter, data }) => write(async (t) => {
      const time = await at(t);
      const row = await t.getState(table, id, { now: time });
      if (!row || row.owner !== owner) return false;
      await t.putState(table, rebase({ ...row, expiresAt, ttlMs, notAfter, ...(data === undefined ? {} : { data }) }, time));
      return true;
    }),
    // The window and the time it was counted at (F5: Retry-After is measured on the same clock as resetAt).
    hit: (key, windowMs) => write(async (t) => {
      const time = await at(t);
      return { ...(await t.hitRateWindow({ key, windowMs, now: time })), now: time };
    }),
    // MA-15: decide(data, now) returns replacement data for the first row of this owner to claim, or null to pass on it.
    // now is the transaction's time (#178); the claimed row carries it as row.now.
    claim: (table, owner, decide) => write(async (t) => {
      const time = await at(t);
      let cursor = 0;
      for (;;) {
        const page = await t.listState(table, { now: time, owner, limit: 1000, afterSeq: cursor });
        if (!page.length) return null;
        for (const { seq, ...row } of page) {
          if (!Number.isSafeInteger(seq) || seq <= cursor) throw new Error("Durable state listing did not advance its cursor");
          cursor = seq;
          const data = decide(row.data, time);
          if (data) { await t.updateState(table, row.id, data); return { ...row, data, now: time }; }
        }
      }
    }),
    // Compare-and-set of one row: change(data, now, getMeta) returns { data, owner }, or null to leave it.
    // getMeta reads metadata under the same write transaction as the decision.
    transition: (table, id, change) => write(async (t) => {
      const row = await t.getState(table, id);
      const next = row && await change(row.data, await at(t), t.getMeta);
      if (next) await t.putState(table, { ...row, ...next });
      return Boolean(next);
    }),
    sweep: () => write(async (t) => await t.sweepState({ now: await at(t) })),
  };
}

export function createMemoryState({ now = Date.now } = {}) {
  const tables = new Map(STATE_TABLES.map((table) => [table, new Map()]));
  const windows = new Map();
  let seq = 0;
  const copy = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const rowsOf = (table) => tables.get(stateTable(table));
  const live = (row, anyAge) => anyAge || row.expiresAt > now();
  const view = ({ id, owner, data, expiresAt }) => ({ id, owner, data: copy(data), expiresAt });
  const matches = (row, owner) => owner === undefined || row.owner === owner;
  const put = (table, row) => {
    const { id, owner = null, data, expiresAt } = deadlineOf(row, now(), () => row.expiresAt);
    const rows = rowsOf(table);
    rows.set(id, { id, owner, data: copy(data), expiresAt, seq: rows.get(id)?.seq ?? ++seq });
  };
  const get = (table, id) => {
    const row = rowsOf(table).get(id);
    return row && live(row) ? view(row) : null;
  };
  const list = (table, { owner, anyAge = false } = {}) => [...rowsOf(table).values()]
    .filter((row) => live(row, anyAge) && matches(row, owner)).sort((a, b) => a.seq - b.seq).map(view);
  return {
    durable: false,
    now,
    clockSource: "host",
    async clock() { return now(); },
    async put(table, row) { put(table, row); },
    async get(table, id) { return get(table, id); },
    async update(table, id, data) {
      const row = rowsOf(table).get(id);
      if (!row) return false;
      row.data = copy(data);
      return true;
    },
    async take(table, id, { owner, anyAge = false } = {}) {
      const rows = rowsOf(table);
      const row = rows.get(id);
      if (!row || !live(row, anyAge) || !matches(row, owner) || (anyAge && isClaimed(row))) return null;
      rows.delete(id);
      return view(row);
    },
    async list(table, options) { return list(table, options); },
    async count(table, { owner } = {}) { return list(table, { owner }).length; },
    async remove(table, id) { rowsOf(table).delete(id); },
    async takeExpired(table, { limit = 100 } = {}) {
      const rows = rowsOf(table);
      const expired = [...rows.values()].filter((row) => row.expiresAt <= now()).sort((a, b) => a.seq - b.seq).slice(0, limit);
      for (const row of expired) rows.delete(row.id);
      return expired.map(view);
    },
    async claimExpired(table, { limit = 100, leaseMs, id, anyAge = false } = {}) {
      checkExpiryTable(table);
      checkLease(leaseMs);
      const rows = rowsOf(table);
      const time = now();
      const due = id !== undefined ? [rows.get(id)].filter((row) => claimable(row, time, anyAge))
        : [...rows.values()].filter((row) => row.expiresAt <= time).sort((a, b) => a.seq - b.seq).slice(0, limit);
      const out = [];
      for (const row of due) {
        if (!claimable(row, time, true)) { row.seq = ++seq; continue; } // leased: to the back of the queue
        const next = claimed(view(row), time, leaseMs);
        rows.set(row.id, { ...next, data: copy(next.data), seq: id !== undefined ? row.seq : ++seq });
        out.push(view(rows.get(row.id)));
      }
      return out;
    },
    async finishExpired(table, id, token) {
      checkExpiryTable(table);
      if (!holds(rowsOf(table).get(id), token)) return false;
      rowsOf(table).delete(id);
      return true;
    },
    async releaseExpired(table, id, token, { reason } = {}) {
      checkExpiryTable(table);
      const row = rowsOf(table).get(id);
      if (!holds(row, token)) return false;
      const next = released(view(row), now(), reason);
      rowsOf(table).set(id, { ...next, data: copy(next.data), seq: row.seq });
      return true;
    },
    async addCapped(table, row, { max = Infinity, countOwner = row.owner, guard } = {}) {
      if (guard) await guard(null); // #180: no shared transaction in memory; the guard checks on its own
      if (list(table, { owner: countOwner }).length >= max) return false;
      put(table, row);
      return true;
    },
    async touch(table, id, { owner, expiresAt, ttlMs, notAfter, data }) {
      const row = get(table, id);
      if (!row || row.owner !== owner) return false;
      put(table, { ...row, expiresAt, ttlMs, notAfter, ...(data === undefined ? {} : { data }) });
      return true;
    },
    async hit(key, windowMs) {
      const t = now();
      let window = windows.get(key);
      if (!window || window.resetAt <= t) window = { count: 0, resetAt: t + windowMs };
      window.count += 1;
      windows.set(key, window);
      return { count: window.count, resetAt: window.resetAt, now: t };
    },
    async claim(table, owner, decide) {
      for (const row of list(table, { owner })) {
        const time = now();
        const data = decide(row.data, time);
        if (data) { put(table, { ...row, data }); return { ...row, data, now: time }; }
      }
      return null;
    },
    async transition(table, id, change) {
      const row = rowsOf(table).get(id);
      const next = row && change(copy(row.data), now());
      if (next) put(table, { ...row, ...next });
      return Boolean(next);
    },
    async sweep() {
      let removed = 0;
      for (const [table, rows] of tables) {
        if (table === "pending_approvals") continue;
        for (const [id, row] of rows) if (row.expiresAt <= now()) { rows.delete(id); removed++; }
      }
      for (const [key, window] of windows) if (window.resetAt <= now()) { windows.delete(key); removed++; }
      return removed;
    },
  };
}
