import test from "node:test";
import assert from "node:assert/strict";
import { createAudit } from "../lib/audit.js";
import { auditTrackerFamilies, renderExposition } from "../lib/metrics.js";
import { args, firstCaller, read, secondCaller, sessionId } from "./helpers/sessionlessTracker.js";

function harness() {
  const entries = [];
  const audit = createAudit({ sink: (entry) => entries.push(entry), now: () => 1000, bulkReadThreshold: 1, mutationThreshold: 1 });
  return { audit, entries, alerts: () => entries.filter(({ level }) => level === "alert") };
}

test("#300 unit AC1/AC3: each source and actor pair gets a window, including mutation calls", () => {
  const { audit, alerts } = harness();
  read(audit, firstCaller);
  read(audit, { ...firstCaller, source: secondCaller.source });
  read(audit, { ...firstCaller, actor: secondCaller.actor });
  assert.equal(alerts().length, 0);
  read(audit, { ...firstCaller, actor: { ...firstCaller.actor, name: "Changed synthetic name" } });
  assert.deepEqual(alerts().map(({ source, actor }) => [source, actor.id]), [[firstCaller.source, firstCaller.actor.id]]);
  for (const caller of [firstCaller, secondCaller, secondCaller]) {
    audit.toolCall({ tool: "upsert_patient", args, ...caller });
  }
  assert.deepEqual(alerts().map(({ event, actor }) => [event, actor.id]),
    [["bulk_reads", firstCaller.actor.id], ["repeated_mutation_proposals", secondCaller.actor.id]]);
});

test("#300 unit AC1/AC3: anonymous, partial identities and issued sessions stay separate", () => {
  const { audit, alerts } = harness();
  read(audit, {});
  read(audit, { source: "mcp", actor: { type: "integration", name: "Actor without ID" } });
  read(audit, { source: "job" });
  read(audit, { actor: firstCaller.actor });
  read(audit, firstCaller);
  read(audit, { ...firstCaller, sessionId: "undefined" });
  read(audit, { ...firstCaller, sessionId });
  assert.equal(alerts().length, 0);
  read(audit, { sessionId: null, actor: { id: "" } });
  read(audit, { ...secondCaller, sessionId });
  assert.deepEqual(alerts().map((entry) => entry.sessionId), [null, sessionId]);
  assert.equal(audit.trackerStats().keys, 7);
});

test("#300 unit AC1/AC2/AC3: odd and long IDs use bounded private keys and existing allowlists", () => {
  const { audit, entries, alerts } = harness();
  const first = { source: "mcp:agent", actor: { id: "syn:one", name: "Fixture display name", role: "reviewer" } };
  const second = { source: "mcp", actor: { id: "agent:syn:one" } };
  const long = { source: "mcp", actor: { id: "unique-long-id-🙂".repeat(4096) } };
  const trackerKeys = [];
  const set = Map.prototype.set;
  Map.prototype.set = function observe(key, value) {
    if (typeof key === "string" && key.startsWith("read:")) trackerKeys.push(key);
    return set.call(this, key, value);
  };
  try {
    for (const caller of [first, second, long, long]) read(audit, caller);
  } finally {
    Map.prototype.set = set;
  }
  assert.equal(trackerKeys.length, 4);
  assert.equal(new Set(trackerKeys).size, 3);
  assert.ok(trackerKeys.every((key) => key.length <= 100));
  assert.ok(trackerKeys.every((key) => ![first.actor.id, second.actor.id, "unique-long-id", first.actor.name, first.actor.role]
    .some((value) => key.includes(value))));
  assert.deepEqual(alerts().map(({ actor }) => actor.id === long.actor.id), [true]);
  for (const { actor, ...outsideActor } of entries) {
    assert.ok(!JSON.stringify(outsideActor).includes("unique-long-id"));
    assert.ok(!JSON.stringify(outsideActor).includes("syn:one"));
    assert.ok(!JSON.stringify(outsideActor).includes(args.name));
    assert.ok(!Object.hasOwn(actor, "name"));
  }
  read(audit, { ...secondCaller, sessionId });
  const metrics = renderExposition(auditTrackerFamilies(audit.trackerStats()));
  assert.match(metrics, /^vet_audit_tracker_keys 4$/m);
  assert.doesNotMatch(metrics, /syn:one|unique-long-id|synthetic-300-session/);
  assert.deepEqual(metrics.split("\n").filter((line) => line.includes("{")),
    ['vet_audit_tracker_evictions_total{reason="expired"} 0', 'vet_audit_tracker_evictions_total{reason="capacity"} 0']);
});
