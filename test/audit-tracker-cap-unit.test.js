import test from "node:test";
import assert from "node:assert/strict";
import { auditTrackerSettings, createAudit } from "../lib/audit.js";

function harness(options) {
  let time = 1000;
  const alerts = [];
  const audit = createAudit({ now: () => time, windowMs: 100, bulkReadThreshold: 1, mutationThreshold: 1,
    sink: (entry) => { if (entry.level === "alert") alerts.push(entry); }, ...options });
  const call = (tool, sessionId) => audit.toolCall({ tool, sessionId });
  return {
    audit, alerts,
    read: (id) => call("find_patient", id),
    mutate: (id) => call("upsert_visit", id),
    advance: (ms) => { time += ms; },
    stats: () => audit.trackerStats(),
  };
}

test("#299 unit AC1/AC3: cap 1 keeps separate read and mutation windows", () => {
  const h = harness(auditTrackerSettings({ VET_AUDIT_TRACKER_MAX_KEYS: "1", VET_AUDIT_WINDOW_MS: "100" }));
  for (let i = 0; i < 2; i++) {
    h.read("synthetic-active");
    h.mutate("synthetic-active");
  }
  assert.deepEqual(h.alerts.map(({ event }) => event), ["bulk_reads", "repeated_mutation_proposals"]);
  assert.equal(h.stats().keys, 2);
  assert.equal(h.stats().evictions.capacity, 0);
  h.advance(100);
  assert.equal(h.audit.sweepTracker(), 2, "one bounded sweep can drain both kinds");
  assert.equal(h.stats().keys, 0);
});

test("#299 unit AC2/AC3: evict the least recently alerting live window and preserve an at-threshold session", () => {
  const h = harness({ maxTrackedKeys: 3, sweepBatch: 1 });
  h.read("at-threshold");
  h.read("earlier-alert");
  h.read("earlier-alert");
  h.advance(1);
  h.read("later-alert");
  h.read("later-alert");
  h.read("new-window");
  assert.equal(h.stats().evictions.capacity, 1);
  h.read("at-threshold");
  h.read("later-alert");
  h.read("earlier-alert");
  assert.deepEqual(h.alerts.map(({ sessionId }) => sessionId), ["earlier-alert", "later-alert", "at-threshold", "later-alert"]);
  assert.ok(h.stats().maxVisitedPerCall <= 2);
});

test("#299 unit AC2/AC3: expiry wins before alert recency at the exact cutoff", () => {
  const h = harness({ maxTrackedKeys: 2, sweepBatch: 1 });
  h.read("expired-unalerted");
  h.advance(1);
  h.read("live-alerted");
  h.read("live-alerted");
  h.advance(99);
  h.read("new-window");
  assert.deepEqual(h.stats().evictions, { capacity: 0, expired: 1 });
  h.read("live-alerted");
  assert.deepEqual(h.alerts.map(({ sessionId }) => sessionId), ["live-alerted", "live-alerted"]);
  assert.ok(h.stats().maxVisitedPerCall <= 2);
});

test("#299 unit AC2/AC3: bounded sweeps with budget 1 service both kinds", () => {
  const h = harness({ maxTrackedKeys: 2, sweepBatch: 1 });
  h.read("first-read");
  h.read("second-read");
  h.mutate("mutation");
  h.advance(100);
  for (let i = 0; i < 3; i++) assert.equal(h.audit.sweepTracker(), 1);
  assert.equal(h.stats().keys, 0);
  assert.equal(h.stats().evictions.expired, 3);
});
