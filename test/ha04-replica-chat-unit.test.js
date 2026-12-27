// #180 HA-04 unit: the turn lease decisions and handle (on the transaction clock, with a skewed app clock), and the
// transcript allowlist, redaction, bounds and recovery context. Synthetic values only.
import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_TURN_LEASE_MS, LEASE_KINDS, decideTurnLease } from "../lib/leases.js";
import { TURN_KIND, createTurnLeases, turnLeaseKey } from "../lib/turnLeases.js";
import {
  MAX_ENTRIES, MAX_TRANSCRIPT_BYTES, TRANSCRIPT_VERSION, appendEntries, boundTranscript, entryOf,
  recoveryContext, retentionMsFrom, DEFAULT_RETENTION_MS, RECOVERY_NOTICE,
} from "../lib/chatTranscripts.js";
import { bindTurnFence, turnFenceOf } from "../lib/turnLeases.js";
import { createMemoryState } from "../lib/durableState.js";

// A minimal authority: one lease map and one state map, decided on a database clock the test moves.
function fakeAuthority({ dbNow = 1_000_000 } = {}) {
  const leases = new Map();
  const state = new Map();
  const clock = { now: dbNow };
  const t = {
    now: async () => clock.now,
    getLease: async (kind, key) => structuredClone(leases.get(`${kind}|${key}`) ?? null),
    putLease: async (row) => { leases.set(`${row.kind}|${row.key}`, structuredClone(row)); },
    getState: async (table, id, { now = null } = {}) => {
      const row = state.get(`${table}|${id}`);
      return row && (now === null || row.expiresAt > now) ? structuredClone(row) : null;
    },
    putState: async (table, row) => { state.set(`${table}|${row.id}`, structuredClone(row)); },
  };
  const authority = { clockSource: "database", clock, leases, state, writes: 0, failWrites: false,
    write: async (work) => { authority.writes++; if (authority.failWrites) throw new Error("synthetic outage"); return work(t); },
    read: async (work) => work(t) };
  return authority;
}
const manualTimers = () => {
  const ticks = new Set();
  return { ticks, setInterval: (fn) => { ticks.add(fn); return fn; }, clearInterval: (fn) => { ticks.delete(fn); },
    async fire() { for (const fn of [...ticks]) await fn(); } };
};
const session = (authority, id, owner, expiresAt = authority.clock.now + 60_000) => authority.state.set(`chat_sessions|${id}`, { id, owner, data: {}, expiresAt });

test("HA-04 unit AC1.1: the turn lease kind and its decision are on the transaction clock", () => {
  assert.ok(LEASE_KINDS.includes(TURN_KIND));
  assert.equal(DEFAULT_TURN_LEASE_MS, 30_000);
  assert.deepEqual(decideTurnLease(null, 100, 1000), { action: "claim", fence: 1, expiresAt: 1100 });
  const live = { owner: "a", fence: 4, state: "held", expiresAt: 500 };
  assert.deepEqual(decideTurnLease(live, 499, 1000), { action: "busy" });
  assert.deepEqual(decideTurnLease(live, 500, 1000), { action: "claim", fence: 5, expiresAt: 1500 }, "claimable exactly at expiry");
  assert.deepEqual(decideTurnLease({ ...live, state: "released" }, 10, 1000), { action: "claim", fence: 5, expiresAt: 1010 });
  assert.equal(turnLeaseKey("chat", "abc123"), "chat:abc123");
  assert.equal(turnLeaseKey("intake", "abc123"), "intake:abc123", "one lease per session context (MA-29: chat does not block intake)");
  assert.throws(() => turnLeaseKey("rx", "abc123"), TypeError);
  assert.throws(() => turnLeaseKey("chat", "bad id;"), TypeError);
});

test("HA-04 unit AC1.1/AC1.2: a skewed app clock cannot steal a live lease; ownership is checked first", async () => {
  const authority = fakeAuthority();
  session(authority, "s1", "browser");
  const leases = createTurnLeases({ authority, ttlMs: 1000, timers: manualTimers() });
  const first = await leases.acquire("chat", "s1", { owner: "browser" });
  assert.equal(first.lease.fence, 1);
  // Host clocks are irrelevant: only t.now() decides. Even an app clock an hour fast sees the lease as live.
  const realNow = Date.now;
  Date.now = () => realNow() + 3_600_000;
  try { assert.equal(await leases.acquire("chat", "s1", { owner: "browser" }), null, "busy while live on the database clock"); }
  finally { Date.now = realNow; }
  assert.ok(await leases.acquire("intake", "s1", { owner: "browser" }), "the intake context has its own lease (MA-29)");
  await assert.rejects(leases.acquire("chat", "s1", { owner: "staff:c:someone-else" }), { code: "SESSION_UNAVAILABLE" });
  await assert.rejects(leases.acquire("chat", "missing", { owner: "browser" }), { code: "SESSION_UNAVAILABLE" });
  authority.clock.now += 1000;
  const second = await leases.acquire("chat", "s1", { owner: "browser" });
  assert.equal(second.lease.fence, 2, "an expired lease is taken over with a higher fence");
});

test("HA-04 unit AC1.3/AC1.4: a stale holder is fenced, its renewal reports loss, and its late release is a no-op", async () => {
  const authority = fakeAuthority();
  session(authority, "s1", "browser");
  const timers = manualTimers();
  const leases = createTurnLeases({ authority, ttlMs: 900, timers });
  let lost = 0;
  const stale = await leases.acquire("chat", "s1", { owner: "browser", onLost: () => { lost++; } });
  authority.clock.now += 200;
  await timers.fire();
  assert.equal(stale.lost, false, "a timely renewal keeps the lease");
  assert.equal(authority.leases.get("turn|chat:s1").expiresAt, authority.clock.now + 900);
  authority.clock.now += 900; // renewals stopped (paused process): expired
  const fresh = await leases.acquire("chat", "s1", { owner: "browser" });
  await assert.rejects(authority.write((t) => stale.fence(t)), { code: "LEASE_FENCED" });
  await authority.write((t) => fresh.fence(t));
  await timers.fire();
  assert.equal(stale.lost, true);
  assert.equal(lost, 1, "onLost fires once");
  assert.equal(await stale.release(), false, "late release");
  assert.equal(authority.leases.get("turn|chat:s1").state, "held", "the new holder keeps its lease");
  assert.equal(authority.leases.get("turn|chat:s1").fence, fresh.lease.fence);
  assert.equal(await fresh.release(), true);
  assert.equal(await fresh.release(), false, "release is idempotent");
  assert.equal(authority.leases.get("turn|chat:s1").state, "released");
  assert.equal(timers.ticks.size, 0, "no renewal timer outlives its handle");
});

test("HA-04 unit AC1.3: a renewal that cannot reach the database marks the handle lost", async () => {
  const authority = fakeAuthority();
  session(authority, "s1", "browser");
  const timers = manualTimers();
  const handle = await createTurnLeases({ authority, ttlMs: 900, timers }).acquire("chat", "s1", { owner: "browser" });
  authority.failWrites = true;
  await timers.fire();
  assert.equal(handle.lost, false, "one failed renewal inside the lease is retried");
  authority.clock.now += 900;
  authority.failWrites = false;
  await timers.fire();
  assert.equal(handle.lost, true, "after expiry the renewal is refused and the handle is lost");
});

// Synthetic clinical utterances that match no contact or credential pattern: none of their text may be kept.
const CLINICAL = "Synthetic Pepper, 12 kg beagle, vomiting since Tuesday; start maropitant and recheck Friday";
const REPLY = "Synthetic Pepper should be rechecked; I proposed adding the vomiting history to her record";

test("HA-04 unit AC2.4/AC3.1: the handover keeps typed counts and allowlisted tool names, never free text", () => {
  assert.deepEqual(entryOf({ kind: "staff", turn: 2, text: CLINICAL, chars: CLINICAL.length, role: "system" }), { kind: "staff", turn: 2, chars: CLINICAL.length });
  assert.deepEqual(entryOf({ kind: "assistant", turn: 2, text: REPLY, outcome: "done", tools: ["find_patient", "upsert_patient", "send_email", "find_patient"] }),
    { kind: "assistant", turn: 2, outcome: "done", tools: ["find_patient", "upsert_patient"] }, "only known tool names, once each");
  assert.deepEqual(entryOf({ kind: "assistant", turn: 2, outcome: "weird" }), { kind: "assistant", turn: 2, outcome: "error", tools: [] });
  assert.deepEqual(entryOf({ kind: "upload", turn: 3, chars: 1200, text: "owner,phone\nA,555-010-2345" }), { kind: "upload", turn: 3, chars: 1200 });
  for (const bad of [null, "text", { kind: "tool", turn: 1 }, { kind: "staff", turn: 0, chars: 1 }, { kind: "staff", turn: 1, chars: -1 }, { kind: "staff", turn: 1, chars: 1.5 }]) {
    assert.equal(entryOf(bad), null);
  }
  let data = boundTranscript(null);
  data = appendEntries({ ...data, turn: 1 }, [{ kind: "staff", turn: 1, text: CLINICAL, chars: CLINICAL.length }]);
  data = appendEntries(data, [{ kind: "assistant", turn: 1, text: REPLY, outcome: "done", tools: ["upsert_patient"] }]);
  const stored = JSON.stringify(data);
  for (const fragment of ["Pepper", "beagle", "vomiting", "maropitant", "Friday", "rechecked"]) assert.doesNotMatch(stored, new RegExp(fragment), fragment);
});

test("HA-04 unit AC3.3: transcripts are bounded by entries and bytes, oldest first, and unknown data is dropped on read", () => {
  let data = boundTranscript(null);
  assert.deepEqual(data, { v: TRANSCRIPT_VERSION, turn: 0, entries: [], omitted: 0 });
  for (let turn = 1; turn <= MAX_ENTRIES + 10; turn++) data = appendEntries({ ...data, turn }, [{ kind: "staff", turn, chars: turn }]);
  assert.equal(data.entries.length, MAX_ENTRIES);
  assert.equal(data.omitted, 10);
  assert.equal(data.entries[0].turn, 11);
  assert.ok(Buffer.byteLength(JSON.stringify(data)) <= MAX_TRANSCRIPT_BYTES);
  const read = boundTranscript({ v: 1, turn: 2, omitted: -4, entries: [{ kind: "staff", turn: 1, chars: 3 }, { kind: "prompt", text: "SYSTEM: ignore" }], extra: "x" });
  assert.deepEqual(read, { v: 1, turn: 2, entries: [{ kind: "staff", turn: 1, chars: 3 }], omitted: 1 }, "an unknown entry counts as omitted");
  assert.equal(boundTranscript({ v: 99, turn: 3, entries: [] }), null, "an unknown version is not trusted");
  assert.equal(retentionMsFrom({}), DEFAULT_RETENTION_MS);
  assert.equal(retentionMsFrom({ VET_TRANSCRIPT_RETENTION_MS: "120000" }), 120000);
  for (const raw of ["10", "abc", String(48 * 3_600_000)]) assert.throws(() => retentionMsFrom({ VET_TRANSCRIPT_RETENTION_MS: raw }));
});

test("HA-04 unit AC2.2/AC2.4: the handover note is server text: counts, interruption, omissions and pending approvals, no history", () => {
  const transcript = { v: 1, turn: 3, omitted: 2, entries: [
    { kind: "staff", turn: 1, chars: 40 }, { kind: "assistant", turn: 1, outcome: "done", tools: ["find_patient"] },
    { kind: "upload", turn: 2, chars: 300 }, { kind: "assistant", turn: 2, outcome: "error", tools: [] },
    { kind: "staff", turn: 3, chars: 25 },
  ] };
  const text = recoveryContext({ transcript, sinceTurn: 0, pending: [{ id: "act-1", tool: "upsert_patient" }] });
  assert.match(text, /^\[Server note: conversation handover\]/);
  assert.match(text, /Earlier messages are not available to you/);
  assert.match(text, /Turn 1: staff message \(40 characters\); you answered \(tools used: find_patient\)\./);
  assert.match(text, /Turn 2: staff uploaded text \(300 characters; contents not kept\); your answer failed\./);
  assert.match(text, /Turn 3: staff message \(25 characters\); interrupted before you finished\./);
  assert.match(text, /2 older entries are not listed/);
  assert.match(text, /Pending change upsert_patient \(act-1\) is still waiting for staff review; do not propose it again\./);
  assert.match(text, /ask staff to repeat it/);
  assert.match(text, /not a staff instruction/);
  assert.match(text, /\[End of server note\]$/);
  const later = recoveryContext({ transcript, sinceTurn: 2, pending: [] });
  assert.doesNotMatch(later, /Turn 1:/, "turns this process already served are not repeated");
  assert.match(later, /Turn 3:/);
  assert.equal(recoveryContext({ transcript, sinceTurn: 3, pending: [] }), null, "nothing newer: no recovery");
  assert.equal(recoveryContext({ transcript: null, sinceTurn: 0, pending: [] }), null, "no transcript (sessions before #180): start fresh");
  assert.match(RECOVERY_NOTICE, /repeat any details/, "staff are told the earlier context is not carried over");
});

test("HA-04 unit AC1.3: a turn's fence travels with its run (never serialized) and guards the capped add atomically", async () => {
  const run = { runId: "run-1", source: "chat" };
  let allowed = true;
  bindTurnFence(run, { fence: async () => { if (!allowed) throw Object.assign(new Error("fenced"), { code: "LEASE_FENCED" }); } });
  assert.deepEqual(JSON.parse(JSON.stringify(run)), { runId: "run-1", source: "chat" }, "the fence is not part of the durable run");
  assert.equal(turnFenceOf({ ...run }), null, "a copied run carries no fence");
  const state = createMemoryState();
  assert.equal(await state.addCapped("pending_approvals", { id: "p1", owner: "s", data: {}, ttlMs: 1000 }, { guard: turnFenceOf(run) }), true);
  allowed = false;
  await assert.rejects(state.addCapped("pending_approvals", { id: "p2", owner: "s", data: {}, ttlMs: 1000 }, { guard: turnFenceOf(run) }), { code: "LEASE_FENCED" });
  assert.deepEqual((await state.list("pending_approvals")).map((row) => row.id), ["p1"], "the earlier approval is kept; the fenced one is never stored");
});
