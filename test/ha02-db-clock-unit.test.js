// #178 HA-02 unit: durable state, agent job claims and the skew monitor decide on the transaction's clock (K2).
import test from "node:test";
import assert from "node:assert/strict";
import { createDurableState } from "../lib/durableState.js";
import { claimJob, retryAt, BACKOFF_MS } from "../lib/agents/jobs.js";
import { createClockMonitor, CLOCK_WARN_INTERVAL_MS } from "../lib/clockSkew.js";

// A fake authority: every operation records its arguments; t.now() answers the "database" time.
function fakeAuthority({ clockSource, dbNow, rows = [] }) {
  const calls = [];
  const tx = new Proxy({}, {
    get: (_, name) => async (...args) => {
      if (name === "now") return dbNow();
      calls.push([name, ...args]);
      if (name === "listState") {
        const { afterSeq } = args[1];
        // Cap keyset reads at one row so the claim has to advance across a short page.
        return afterSeq === undefined ? rows : rows.filter((row) => row.seq > afterSeq).slice(0, 1);
      }
      if (name === "getState") return rows.find((row) => row.id === args[1]) ?? null;
      if (name === "countState") return 0;
      if (name === "hitRateWindow") return { count: 1, resetAt: 0 };
      return null;
    },
  });
  return { clockSource, calls, read: async (work) => work(tx), write: async (work) => work(tx) };
}

test("HA-02 unit: on a database clock, durable state compares against t.now(), not the injected host clock", async () => {
  const authority = fakeAuthority({ clockSource: "database", dbNow: () => 5_000_000 });
  const state = createDurableState({ authority, now: () => 1_000 });
  await state.get("staff_sessions", "s");
  await state.take("oidc_states", "o", {});
  await state.list("chat_sessions");
  await state.count("pending_intakes");
  await state.takeExpired("pending_approvals");
  await state.sweep();
  await state.hit("chat:ip", 60_000);
  const nows = authority.calls.map((call) => call.at(-1).now);
  assert.deepEqual(nows, [5_000_000, 5_000_000, 5_000_000, 5_000_000, 5_000_000, 5_000_000, 5_000_000]);
});

test("HA-02 unit: a caller deadline keeps its remaining time when stored on database time", async () => {
  const authority = fakeAuthority({ clockSource: "database", dbNow: () => 9_000_000 });
  const state = createDurableState({ authority, now: () => 1_000 }); // a host 8999 s behind the database
  await state.put("staff_sessions", { id: "s", owner: null, data: {}, expiresAt: 1_000 + 120_000 });
  await state.addCapped("pending_approvals", { id: "a", owner: "x", data: {}, expiresAt: 1_000 + 300_000 }, { max: 5 });
  assert.equal(authority.calls.find((c) => c[0] === "putState" && c[2].id === "s")[2].expiresAt, 9_000_000 + 120_000);
  assert.equal(authority.calls.find((c) => c[0] === "putState" && c[2].id === "a")[2].expiresAt, 9_000_000 + 300_000);
});

test("HA-02 unit: claim and transition hand the transaction time to their decisions; clock() reads it", async () => {
  const held = { id: "held", owner: "open", data: { n: 0 }, expiresAt: 1e13, seq: 2 };
  const row = { id: "j", owner: "open", data: { n: 1 }, expiresAt: 1e13, seq: 5 };
  const authority = fakeAuthority({ clockSource: "database", dbNow: () => 7_777, rows: [held, row] });
  const state = createDurableState({ authority, now: () => 1 });
  const seen = [];
  const claimed = await state.claim("agent_jobs", "open", (data, at) => {
    seen.push(at);
    return data.n === 1 ? { ...data, n: 2 } : null;
  });
  await state.transition("agent_jobs", "j", (data, at) => { seen.push(at); return null; });
  assert.deepEqual(authority.calls.filter(([name]) => name === "listState"), [
    ["listState", "agent_jobs", { owner: "open", now: 7_777, limit: 1_000, afterSeq: 0 }],
    ["listState", "agent_jobs", { owner: "open", now: 7_777, limit: 1_000, afterSeq: held.seq }],
  ]);
  assert.deepEqual(seen, [7_777, 7_777, 7_777]);
  assert.equal(claimed.id, row.id);
  assert.equal(claimed.now, 7_777);
  assert.equal(await state.clock(), 7_777);
});

test("HA-02 unit: on a host clock (SQLite) durable state keeps the injected now and stores deadlines as given", async () => {
  const authority = fakeAuthority({ clockSource: "host", dbNow: () => 5_000_000 });
  const state = createDurableState({ authority, now: () => 1_000 });
  await state.get("staff_sessions", "s");
  await state.put("staff_sessions", { id: "s", owner: null, data: {}, expiresAt: 2_000 });
  assert.equal(authority.calls[0].at(-1).now, 1_000);
  assert.equal(authority.calls[1][2].expiresAt, 2_000);
  assert.equal(await state.clock(), 1_000);
});

test("HA-02 unit: a job claim and its retry use the given transaction time; backoff stays 1 and 5 minutes", () => {
  const at = 10_000_000;
  const queued = { status: "queued", nextAt: at, attempts: 0 };
  const running = { status: "running", leaseUntil: at + 1, attempts: 1 };
  const claimed = claimJob(queued, at, 300_000);
  assert.equal(claimed.status, "running");
  assert.equal(claimed.leaseUntil, at + 300_000);
  assert.equal(claimed.attempts, 1);
  assert.equal(claimJob({ ...queued, nextAt: at + 1 }, at, 300_000), null, "not yet due");
  assert.equal(claimJob(running, at, 300_000), null, "a live lease is never taken");
  assert.equal(claimJob(running, at + 1, 300_000).attempts, 2, "a lease that ran out (by this time) is taken over");
  assert.deepEqual(BACKOFF_MS, [60_000, 300_000]);
  assert.equal(retryAt(at, 1), at + 60_000);
  assert.equal(retryAt(at, 2), at + 300_000);
});

test("HA-02 unit: the skew monitor reports host or database time, warns over the threshold at most every 10 minutes", async () => {
  const logs = [];
  let host = 1_000_000;
  let db = 1_000_000 + 4_321;
  const authority = { clockSource: "database", read: async (work) => work({ now: async () => db }) };
  const monitor = createClockMonitor({ authority, env: {}, log: (line) => logs.push(line), hostNow: () => host });
  assert.deepEqual(monitor.status(), { source: "database", skewMs: null }, "unknown before the first sample");
  await monitor.sample();
  assert.deepEqual(monitor.status(), { source: "database", skewMs: 4_321 });
  assert.equal(logs.length, 1);
  assert.match(logs[0], /clock skew/i);
  assert.match(logs[0], /4321 ms/);
  assert.doesNotMatch(logs[0], /postgres|password|:\/\//i);
  host += CLOCK_WARN_INTERVAL_MS - 1; db = host + 5_000;
  await monitor.sample();
  assert.equal(logs.length, 1, "throttled");
  host += 2; db = host - 3_000;
  await monitor.sample();
  assert.equal(logs.length, 2, "after 10 minutes it warns again");
  assert.equal(monitor.status().skewMs, -3_000);
  host += CLOCK_WARN_INTERVAL_MS * 2; db = host + 100;
  await monitor.sample();
  assert.equal(logs.length, 2, "below the threshold nothing is logged");
  assert.equal(CLOCK_WARN_INTERVAL_MS, 10 * 60 * 1000);

  const host2 = createClockMonitor({ authority: { clockSource: "host" }, env: {}, log: () => assert.fail("no log") });
  await host2.sample();
  assert.deepEqual(host2.status(), { source: "host", skewMs: 0 });
  assert.deepEqual(createClockMonitor({ authority: undefined, env: {} }).status(), { source: "host", skewMs: 0 });

  const failing = createClockMonitor({ authority: { clockSource: "database", read: async () => { throw new Error("down"); } }, env: {}, log: () => {} });
  await failing.sample(); // never throws: skew is informational
  assert.deepEqual(failing.status(), { source: "database", skewMs: null });

  const strict = createClockMonitor({ authority, env: { VET_CLOCK_SKEW_WARN_MS: "10000" }, log: (line) => logs.push(line), hostNow: () => host });
  db = host + 5_000;
  await strict.sample();
  assert.equal(logs.length, 2, "a custom threshold is honoured");
  for (const bad of ["-1", "abc", "1.5", "86400001"]) {
    assert.throws(() => createClockMonitor({ authority, env: { VET_CLOCK_SKEW_WARN_MS: bad } }), /VET_CLOCK_SKEW_WARN_MS must be an integer/);
  }
});
