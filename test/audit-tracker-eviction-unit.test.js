// #249 UNIT: the in-memory tool anomaly tracker in createAudit (lib/audit.js) keeps only live windows, with a
// controlled clock. Expired keys are evicted by a bounded sweep (at most `sweepBatch` keys visited per touch or
// sweepTracker() call), a hard cap evicts the oldest-touched key if none has alerted, and each window keeps at most threshold + 1
// stamps. The read and mutation thresholds, the exact window boundary and the separation of kinds and sessions are
// unchanged. Synthetic session ids only.
import test from "node:test";
import assert from "node:assert/strict";
import * as auditModule from "../lib/audit.js";
import * as metricsModule from "../lib/metrics.js";

// Namespace imports, so each test fails on its own assertion (not a missing export) before the fix.
const { createAudit } = auditModule;
const { renderExposition } = metricsModule;
const auditTrackerSettings = (env) => { assert.equal(typeof auditModule.auditTrackerSettings, "function", "auditTrackerSettings is exported"); return auditModule.auditTrackerSettings(env); };
const auditTrackerFamilies = (stats) => { assert.equal(typeof metricsModule.auditTrackerFamilies, "function", "auditTrackerFamilies is exported"); return metricsModule.auditTrackerFamilies(stats); };
const SWEEP_BATCH = auditModule.AUDIT_TRACKER_DEFAULTS?.sweepBatch ?? 32;

// The tracker's real Map, found by instrumenting Map.prototype.set while `fn` runs: an observation that does not rely
// on the tracker's own stats.
function observeTrackerMap(fn) {
  const maps = new Set();
  const original = Map.prototype.set;
  Map.prototype.set = function set(key, value) {
    if (typeof key === "string" && /^(read|mutation):/.test(key)) maps.add(this);
    return original.call(this, key, value);
  };
  try { fn(); } finally { Map.prototype.set = original; }
  return [...maps];
}

function harness(options = {}) {
  const clock = { t: 1_000_000 };
  const entries = [];
  const audit = createAudit({ sink: (entry) => entries.push(entry), now: () => clock.t, ...options });
  const read = (sessionId) => audit.toolCall({ tool: "find_patient", args: { id: "x" }, sessionId, source: "chat" });
  const mutate = (sessionId) => audit.toolCall({ tool: "upsert_visit", args: { patientId: "x" }, sessionId, source: "chat" });
  const alerts = (event) => entries.filter((entry) => entry.level === "alert" && (!event || entry.event === event));
  const stats = () => audit.trackerStats?.() ?? { evictions: {} };
  return { clock, entries, audit, read, mutate, alerts, stats };
}

test("#249 unit AC1: the issue's 1,000-session turnover leaves at most one key, and a sweep leaves none", () => {
  const h = harness({ windowMs: 100 });
  let largest = 0;
  const [tracker] = observeTrackerMap(() => {
    for (let i = 0; i < 1000; i++) {
      h.read(`syn-session-${i}`);
      h.clock.t += 101;
      largest = Math.max(largest, h.stats().keys ?? 0);
    }
  });
  assert.ok(tracker, "the tracker map was observed");
  assert.equal(tracker.size, 1, "the real map holds only the last session's (now expired) window before a sweep");
  assert.equal(h.stats().keys, 1, "trackerStats agrees with the real map");
  assert.ok(largest <= 1, `the tracker never held more than one key during turnover (held ${largest})`);
  assert.ok(h.audit.sweepTracker() <= SWEEP_BATCH);
  assert.equal(tracker.size, 0, "the real map is empty after the sweep");
  assert.equal(h.stats().keys, 0, "a sweep after the final clock advance leaves no expired key");
  assert.equal(h.stats().evictions.expired, 1000);
  assert.equal(h.stats().evictions.capacity, 0);
  assert.equal(h.alerts().length, 0, "one read per session raises no alert");
});

test("#249 unit AC1: per-call work is bounded by sweepBatch, and an expired backlog drains over later calls", () => {
  const h = harness({ windowMs: 1000, sweepBatch: 8 });
  for (let i = 0; i < 100; i++) h.read(`syn-live-${i}`);
  assert.equal(h.stats().keys, 100, "live windows are kept");
  assert.ok(h.stats().maxVisitedPerCall <= 8, "live keys stop the sweep at the first key");
  h.clock.t += 5000; // every window has expired
  h.read("syn-new-0");
  assert.equal(h.stats().keys, 100 - 8 + 1, "one call evicts at most sweepBatch expired keys");
  let calls = 1;
  while (h.stats().keys > calls) { h.read(`syn-new-${calls}`); calls++; }
  assert.equal(calls, Math.ceil(100 / 8), "the backlog drains in ceil(n / sweepBatch) calls");
  assert.ok(h.stats().maxVisitedPerCall <= 8 + 1, `per-call visits stay within sweepBatch plus one cap eviction (${h.stats().maxVisitedPerCall})`);
});

test("#249 unit AC2: a stamp exactly windowMs old is outside the window, for counting and for eviction", () => {
  const h = harness({ windowMs: 100, bulkReadThreshold: 1 });
  h.read("syn-edge-a");
  h.clock.t += 99;
  h.read("syn-edge-a");
  assert.equal(h.alerts("bulk_reads").length, 1, "99 ms later the first stamp still counts (2 > 1)");

  h.read("syn-edge-b");
  h.clock.t += 100;
  h.read("syn-edge-b");
  assert.equal(h.alerts("bulk_reads").length, 1, "exactly 100 ms later the first stamp is outside the window");

  const s = harness({ windowMs: 100 });
  s.read("syn-edge-c");
  s.clock.t += 99;
  s.audit.sweepTracker();
  assert.equal(s.stats().keys, 1, "a window whose newest stamp is 99 ms old is live");
  s.clock.t += 1;
  s.audit.sweepTracker();
  assert.equal(s.stats().keys, 0, "a window whose newest stamp is exactly windowMs old is evicted");
});

test("#249 unit AC2: after a long quiet period the tracker empties and the first call starts a fresh window", () => {
  const h = harness({ windowMs: 60_000, sweepBatch: 32 });
  for (let n = 0; n < 20; n++) h.read("syn-heavy"); // exactly at the default threshold: no alert yet
  for (let i = 0; i < 40; i++) h.read(`syn-quiet-${i}`);
  assert.equal(h.alerts().length, 0);
  h.clock.t += 6 * 60 * 60 * 1000; // six quiet hours
  h.audit.sweepTracker();
  h.audit.sweepTracker();
  assert.equal(h.stats().keys, 0, "two bounded sweeps empty 41 expired keys");
  h.read("syn-heavy");
  assert.equal(h.alerts().length, 0, "the heavy session's old reads no longer count");
  assert.equal(h.stats().keys, 1);
  assert.equal(h.stats().stamps, 1, "a fresh window with one stamp");
});

test("#249 unit AC1: the hard cap evicts the oldest-touched key first and counts it", () => {
  const h = harness({ windowMs: 60_000, maxTrackedKeys: 3, bulkReadThreshold: 2 });
  h.read("syn-a");
  h.read("syn-b");
  h.read("syn-c");
  h.read("syn-a"); // a is now the most recently touched
  h.read("syn-d"); // over the cap: b, the oldest-touched, goes
  assert.equal(h.stats().keys, 3);
  assert.equal(h.stats().evictions.capacity, 1);
  h.read("syn-a");
  assert.equal(h.alerts("bulk_reads").length, 1, "a kept its window: its third read alerts (3 > 2)");
  h.read("syn-b");
  h.read("syn-b");
  assert.equal(h.alerts("bulk_reads").length, 1, "b was evicted, so it started a fresh window (2 reads, no alert)");

  const one = harness({ windowMs: 60_000, maxTrackedKeys: 1 });
  for (let i = 0; i < 10; i++) { one.read(`syn-one-${i}`); one.mutate(`syn-one-${i}`); }
  assert.equal(one.stats().keys, 2, "a cap of 1 holds one key per kind");
  assert.equal(one.stats().evictions.capacity, 18, "nine same-kind evictions for each tool kind");
});

test("#249 unit AC2: thresholds, kinds and sessions are unchanged, and each window holds at most threshold + 1 stamps", () => {
  const h = harness();
  for (let n = 0; n < 20; n++) h.read("syn-reader");
  for (let n = 0; n < 5; n++) h.mutate("syn-reader");
  for (let n = 0; n < 15; n++) h.read("syn-other");
  assert.equal(h.alerts().length, 0, "20 reads and 5 mutations are at, not over, the default thresholds");
  h.read("syn-reader");
  assert.deepEqual(h.alerts().map((entry) => [entry.event, entry.sessionId, entry.threshold]), [["bulk_reads", "syn-reader", 20]]);
  h.mutate("syn-reader");
  assert.deepEqual(h.alerts().map((entry) => entry.event), ["bulk_reads", "repeated_mutation_proposals"]);
  for (let n = 0; n < 30; n++) h.read("syn-reader");
  assert.equal(h.alerts("bulk_reads").length, 31, "every read over the threshold still alerts");
  assert.equal(h.alerts("bulk_reads").filter((entry) => entry.sessionId === "syn-other").length, 0, "sessions stay separate");
  assert.equal(h.stats().keys, 3, "read and mutation windows are separate keys");
  assert.ok(h.stats().stamps <= 21 + 6 + 15, `stamps are capped at threshold + 1 per window (${h.stats().stamps})`);
  assert.equal(h.stats().stamps, 21 + 6 + 15);
});

test("#249 unit: a clock that goes backwards keeps the window and never throws", () => {
  const h = harness({ windowMs: 100, bulkReadThreshold: 1 });
  h.read("syn-back");
  h.clock.t -= 500;
  assert.doesNotThrow(() => h.read("syn-back"));
  assert.equal(h.alerts("bulk_reads").length, 1, "a stamp in the future still counts, as before");
  assert.doesNotThrow(() => h.audit.sweepTracker());
  assert.equal(h.stats().keys, 1, "a window with a future stamp is not evicted");
});

test("#249 unit: tracker settings from the environment are strict, and the metrics families carry no session value", () => {
  assert.deepEqual(auditTrackerSettings({}), { windowMs: 60_000, maxTrackedKeys: 10_000 });
  assert.deepEqual(auditTrackerSettings({ VET_AUDIT_WINDOW_MS: "250", VET_AUDIT_TRACKER_MAX_KEYS: "8" }), { windowMs: 250, maxTrackedKeys: 8 });
  for (const bad of ["0", "-1", "abc", "1.5"]) {
    assert.throws(() => auditTrackerSettings({ VET_AUDIT_TRACKER_MAX_KEYS: bad }), /VET_AUDIT_TRACKER_MAX_KEYS must be an integer/);
    assert.throws(() => auditTrackerSettings({ VET_AUDIT_WINDOW_MS: bad }), /VET_AUDIT_WINDOW_MS must be an integer/);
  }
  const h = harness({ windowMs: 100, maxTrackedKeys: 2 });
  for (let i = 0; i < 3; i++) h.read(`syn-metric-${i}`);
  h.clock.t += 100;
  h.audit.sweepTracker();
  const text = renderExposition(auditTrackerFamilies(h.stats()));
  assert.match(text, /^# TYPE vet_audit_tracker_keys gauge$/m);
  assert.match(text, /^vet_audit_tracker_keys 0$/m);
  assert.match(text, /^vet_audit_tracker_evictions_total\{reason="capacity"\} 1$/m);
  assert.match(text, /^vet_audit_tracker_evictions_total\{reason="expired"\} 2$/m);
  assert.doesNotMatch(text, /syn-metric/);
  assert.deepEqual(auditTrackerFamilies(undefined).flatMap((family) => family.samples), [], "no tracker, no samples");
});
