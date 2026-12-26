// #179 HA-03 unit: lease/tick decisions for clinic-scoped scheduled work at interval boundaries and expiry, including a
// stale owner returning after expiry (AC1, AC3). A synthetic in-memory authority with an injected transaction clock.
import test from "node:test";
import assert from "node:assert/strict";
import { decideScheduledTick, holds, LEASE_KINDS, slotEnd } from "../lib/leases.js";
import { CHECKS_PER_INTERVAL, SCHEDULED_WORK, catalogRefreshJob, checkEveryMs, createScheduler, scheduleLeaseKey } from "../lib/scheduledWork.js";

const I = 1000;

// One shared "authority": serialized writes, a lease map and a transaction clock the test moves.
function fakeAuthority(start = 10 * I) {
  const leases = new Map();
  const clock = { now: start };
  let queue = Promise.resolve();
  const authority = {
    leases, clock, failNext: 0,
    write(work) {
      const run = queue.then(async () => {
        if (authority.failNext > 0) { authority.failNext--; throw Object.assign(new Error("synthetic outage"), { code: "STORAGE_UNAVAILABLE" }); }
        const t = {
          now: async () => clock.now,
          getLease: async (kind, key) => (leases.has(`${kind}/${key}`) ? { ...leases.get(`${kind}/${key}`) } : null),
          putLease: async (row) => { leases.set(`${row.kind}/${row.key}`, { ...row }); },
        };
        return await work(t);
      });
      queue = run.catch(() => {});
      return run;
    },
  };
  return authority;
}

test("HA-03 unit AC1: a slot is claimed once, skipped while live and claimable exactly at its end", () => {
  assert.ok(LEASE_KINDS.includes("schedule"));
  const first = decideScheduledTick(null, 10 * I + 250, I);
  assert.deepEqual(first, { action: "claim", fence: 1, expiresAt: 11 * I }, "the claim covers the rest of its slot");
  const row = { owner: "o1", fence: 1, expiresAt: first.expiresAt, state: "held" };
  assert.deepEqual(decideScheduledTick(row, 11 * I - 1, I), { action: "skip", reason: "claimed" }, "last millisecond of the slot");
  assert.deepEqual(decideScheduledTick(row, 11 * I, I), { action: "claim", fence: 2, expiresAt: 12 * I }, "the boundary starts a new slot");
  assert.deepEqual(decideScheduledTick({ ...row, state: "released" }, 10 * I + 500, I).action, "claim");
  assert.equal(decideScheduledTick(row, 15 * I + 1, I).expiresAt, 16 * I, "a late tick claims the slot it falls in, never a past one");
  assert.equal(slotEnd(0, I), I);
  assert.throws(() => decideScheduledTick(null, 0, 0), /intervalMs/);
  assert.throws(() => decideScheduledTick(null, Number.NaN, I), /now/);
});

test("HA-03 unit AC3: a stale owner never holds the lease after expiry or after another replica's claim", () => {
  const stale = { kind: "schedule", key: "north:scheduled-snapshot", owner: "old", fence: 3, expiresAt: 11 * I };
  const row = { ...stale, state: "held" };
  assert.equal(holds(row, stale, 11 * I - 1), true);
  assert.equal(holds(row, stale, 11 * I), false, "expired even when no one else has claimed yet");
  const next = decideScheduledTick(row, 11 * I + 10, I);
  const taken = { ...row, owner: "new", fence: next.fence, expiresAt: next.expiresAt };
  assert.equal(holds(taken, stale, 11 * I + 20), false, "the fence moved");
  assert.equal(holds(taken, { ...stale, owner: "new", fence: 3 }, 11 * I + 20), false, "owner alone is not enough");
});

test("HA-03 unit AC1: lease names are distinct per job and scoped to the clinic", () => {
  assert.deepEqual(SCHEDULED_WORK, ["scheduled-snapshot", "expired-sweep", "catalog-refresh"]);
  assert.equal(scheduleLeaseKey("north", "scheduled-snapshot"), "north:scheduled-snapshot");
  assert.notEqual(scheduleLeaseKey("north", "expired-sweep"), scheduleLeaseKey("south", "expired-sweep"));
  assert.equal(scheduleLeaseKey(null, "catalog-refresh"), "unbound:catalog-refresh");
  assert.throws(() => scheduleLeaseKey("north", "anything-else"), /Unknown scheduled work/);
  assert.throws(() => scheduleLeaseKey("north/../x", "expired-sweep"), /Invalid clinic id/);
  assert.equal(checkEveryMs(I), I / CHECKS_PER_INTERVAL);
  assert.equal(checkEveryMs(1), 1);
});

test("HA-03 unit AC1/AC3: three schedulers on one authority run each slot exactly once; skipped ticks do nothing", async () => {
  const authority = fakeAuthority();
  const replicas = ["a", "b", "c"].map(() => createScheduler({ authority, clinicId: "north" }));
  const effects = [];
  const work = (who) => async (claim) => { effects.push({ who, fence: claim.fence, slot: Math.floor(authority.clock.now / I) }); };
  for (let check = 0; check < 4 * CHECKS_PER_INTERVAL; check++) {
    authority.clock.now = 10 * I + check * checkEveryMs(I);
    const results = await Promise.all(replicas.map((s, i) => s.tick("scheduled-snapshot", I, work(i))));
    assert.ok(results.filter((r) => r.status === "ran").length <= 1, "never two holders in one check");
  }
  assert.deepEqual(effects.map((e) => e.slot), [10, 11, 12, 13], "one effect per interval slot");
  assert.deepEqual(effects.map((e) => e.fence), [1, 2, 3, 4], "the fence increments on every claim");

  // Independent named work: a live snapshot claim never blocks the sweep or the catalog check.
  const sweep = await replicas[1].tick("expired-sweep", I, async () => {});
  const catalog = await replicas[2].tick("catalog-refresh", I, async () => {});
  assert.deepEqual([sweep.status, catalog.status], ["ran", "ran"]);
  assert.equal((await replicas[0].tick("expired-sweep", I, async () => assert.fail("skipped tick ran"))).status, "skipped");
});

test("HA-03 unit AC3: a paused holder returning after expiry is fenced and another replica takes the next slot", async () => {
  const authority = fakeAuthority();
  const [a, b] = [createScheduler({ authority, clinicId: "north" }), createScheduler({ authority, clinicId: "north" })];
  const committed = [];
  let resume;
  const paused = new Promise((resolve) => { resume = resolve; });
  // A claims slot 10 and stalls before committing (a GC pause, a stopped process, a slow database).
  const stalled = a.tick("scheduled-snapshot", I, async (claim) => {
    await paused;
    await authority.write(async (t) => { await a.fence(t, claim); committed.push(["a", claim.fence]); });
  });
  await new Promise((resolve) => setImmediate(resolve));
  // Inside slot 10, B skips; once the slot ends B takes over within the interval.
  authority.clock.now = 10 * I + 900;
  assert.equal((await b.tick("scheduled-snapshot", I, async () => assert.fail("B ran while A held the slot"))).status, "skipped");
  authority.clock.now = 11 * I + 5;
  const takeover = await b.tick("scheduled-snapshot", I, async (claim) => {
    await authority.write(async (t) => { await b.fence(t, claim); committed.push(["b", claim.fence]); });
  });
  assert.equal(takeover.status, "ran");
  resume();
  assert.equal((await stalled).status, "fenced", "the stale holder commits nothing");
  assert.deepEqual(committed, [["b", 2]]);
});

test("HA-03 unit AC3: a database error while claiming runs nothing and the next check retries; stop() ends ticks", async () => {
  const authority = fakeAuthority();
  const s = createScheduler({ authority, clinicId: "north" });
  authority.failNext = 1;
  await assert.rejects(s.tick("expired-sweep", I, async () => assert.fail("ran without a claim")), /synthetic outage/);
  assert.equal(authority.leases.size, 0, "no claim recorded");
  assert.equal((await s.tick("expired-sweep", I, async () => {})).status, "ran", "retried on the next check");
  // A job that fails keeps its claim: the slot is not retried by another replica, the next slot is.
  authority.clock.now = 11 * I;
  await assert.rejects(s.tick("expired-sweep", I, async () => { throw new Error("job failed"); }), /job failed/);
  assert.equal((await createScheduler({ authority, clinicId: "north" }).tick("expired-sweep", I, async () => {})).status, "skipped");
  const timers = { handles: [], setInterval(fn, ms) { const h = { fn, ms, unref() {} }; this.handles.push(h); return h; }, clearInterval(h) { h.cleared = true; } };
  const timed = createScheduler({ authority, clinicId: "north", timers });
  timed.every("scheduled-snapshot", I, async () => {});
  assert.equal(timers.handles[0].ms, I / CHECKS_PER_INTERVAL);
  await timed.stop();
  assert.equal(timers.handles[0].cleared, true);
  assert.deepEqual(await timed.tick("scheduled-snapshot", I, async () => assert.fail("ran after stop")), { status: "skipped", reason: "stopped" });
});

test("HA-03 unit AC1: claims fail closed until the clinic binding check succeeds", async () => {
  const authority = fakeAuthority();
  let bound = false;
  const s = createScheduler({ authority, clinicId: "north", before: async () => { if (!bound) throw new Error("clinic binding unverified"); } });
  let ran = false;
  await assert.rejects(s.tick("scheduled-snapshot", I, async () => { ran = true; }), /clinic binding unverified/);
  assert.equal(ran, false);
  assert.equal(authority.leases.size, 0, "no lease is taken while the binding is unverified");
  bound = true;
  assert.equal((await s.tick("scheduled-snapshot", I, async () => { ran = true; })).status, "ran");
  assert.equal(ran, true);
});

test("HA-03 unit AC1: the catalog refresh winner syncs its pointer before checking its claim and processing flags", async () => {
  const order = [];
  const job = catalogRefreshJob({ check: async () => order.push("check"), syncPointer: async () => order.push("sync"), processFlags: async () => order.push("flags") });
  await job({ fence: 1 });
  assert.deepEqual(order, ["sync", "check", "flags"]);
  order.length = 0;
  const fenced = catalogRefreshJob({ check: async () => { order.push("check"); throw Object.assign(new Error("fenced"), { code: "LEASE_FENCED" }); },
    syncPointer: async () => order.push("sync"), processFlags: async () => order.push("flags") });
  await assert.rejects(fenced({ fence: 1 }), /fenced/);
  assert.deepEqual(order, ["sync", "check"], "a fenced winner processes no flags");
});
