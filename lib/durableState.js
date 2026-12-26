// #139 DB-06 (K5): the small store interface behind every piece of session and workflow state that used to live in
// process memory (OIDC states and staff sessions, the chat session registry, pending uploads, pending approvals,
// integration-proposal outcomes and rate-limit windows).
//
// createDurableState({ authority }) keeps it in the clinic authority (SQLite or PostgreSQL), so it survives a restart
// and is shared by every replica. Each call is one authority transaction; takes and capped adds are single use
// under the authority's write lock. createMemoryState() is the same async interface in process memory, for injected
// test doubles and evaluation runs that have no authority. Rows are { id, owner, data, expiresAt } (ms epoch);
// data must be plain JSON. Expired rows are never returned and are removed by sweep() (pending approvals excepted:
// the approval gate takes them with takeExpired() so their terminal is recorded).
import { STATE_TABLES, stateTable } from "./storage/authorityPort.js";

export function createDurableState({ authority, now = Date.now }) {
  if (typeof authority?.write !== "function" || typeof authority?.read !== "function") throw new Error("Durable state needs a storage authority");
  const read = (work) => authority.read(work);
  const write = (work) => authority.write(work);
  // #178 HA-02 (K2): on a database clock (PostgreSQL) every expiry and claim is decided on t.now() of the same
  // transaction, so replicas with skewed host clocks agree. SQLite keeps the injected host clock (one host by design).
  const databaseClock = authority.clockSource === "database";
  const at = async (t) => (databaseClock ? await t.now() : now());
  // A caller computes a deadline on its own clock (now() + ttl); it is stored as the same remaining time on the
  // transaction's clock. Identity on a host clock.
  const rebase = (row, time) => (databaseClock && Number.isFinite(row?.expiresAt) ? { ...row, expiresAt: time + (row.expiresAt - now()) } : row);
  return {
    durable: true,
    now,
    // The transaction time a decision would use right now (skew sampling, startup recovery).
    clock: () => read(async (t) => await at(t)),
    put: (table, row) => write(async (t) => { await t.putState(table, rebase(row, await at(t))); }),
    get: (table, id) => read(async (t) => await t.getState(table, id, { now: await at(t) })),
    update: (table, id, data) => write(async (t) => await t.updateState(table, id, data)),
    take: (table, id, { owner, anyAge = false } = {}) => write(async (t) => await t.takeState(table, id, { now: anyAge ? null : await at(t), owner })),
    list: (table, { owner, anyAge = false } = {}) => read(async (t) => await t.listState(table, { now: anyAge ? null : await at(t), owner })),
    count: (table, { owner } = {}) => read(async (t) => await t.countState(table, { now: await at(t), owner })),
    remove: (table, id) => write(async (t) => { await t.deleteState(table, id); }),
    takeExpired: (table, { limit = 100 } = {}) => write(async (t) => await t.takeExpiredState(table, { now: await at(t), limit })),
    // Count and insert in ONE transaction, so concurrent processes cannot both pass a cap.
    addCapped: (table, row, { max = Infinity, countOwner = row.owner } = {}) => write(async (t) => {
      const time = await at(t);
      if (Number.isFinite(max) && await t.countState(table, { now: time, owner: countOwner }) >= max) return false;
      await t.putState(table, rebase(row, time));
      return true;
    }),
    // Extends an unexpired row of this owner; false (and nothing written) when it is missing, expired or not theirs.
    touch: (table, id, { owner, expiresAt, data }) => write(async (t) => {
      const time = await at(t);
      const row = await t.getState(table, id, { now: time });
      if (!row || row.owner !== owner) return false;
      await t.putState(table, rebase({ ...row, expiresAt, ...(data === undefined ? {} : { data }) }, time));
      return true;
    }),
    hit: (key, windowMs) => write(async (t) => await t.hitRateWindow({ key, windowMs, now: await at(t) })),
    // MA-15: decide(data, now) returns replacement data for the first row of this owner to claim, or null to pass on it.
    // now is the transaction's time (#178); the claimed row carries it as row.now.
    claim: (table, owner, decide) => write(async (t) => {
      const time = await at(t);
      for (const row of await t.listState(table, { now: time, owner })) {
        const data = decide(row.data, time);
        if (data) { await t.updateState(table, row.id, data); return { ...row, data, now: time }; }
      }
      return null;
    }),
    // Compare-and-set of one row: change(data, now) returns { data, owner }, or null to leave it.
    transition: (table, id, change) => write(async (t) => {
      const row = await t.getState(table, id);
      const next = row && change(row.data, await at(t));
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
  const put = (table, { id, owner = null, data, expiresAt }) => {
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
      if (!row || !live(row, anyAge) || !matches(row, owner)) return null;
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
    async addCapped(table, row, { max = Infinity, countOwner = row.owner } = {}) {
      if (list(table, { owner: countOwner }).length >= max) return false;
      put(table, row);
      return true;
    },
    async touch(table, id, { owner, expiresAt, data }) {
      const row = get(table, id);
      if (!row || row.owner !== owner) return false;
      put(table, { ...row, expiresAt, ...(data === undefined ? {} : { data }) });
      return true;
    },
    async hit(key, windowMs) {
      const t = now();
      let window = windows.get(key);
      if (!window || window.resetAt <= t) window = { count: 0, resetAt: t + windowMs };
      window.count += 1;
      windows.set(key, window);
      return { count: window.count, resetAt: window.resetAt };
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
