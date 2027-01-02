import assert from "node:assert/strict";
import test from "node:test";
import { createAudit } from "../lib/audit.js";
import { InvalidIntegerSetting } from "../lib/envConfig.js";

test("#302 integration AC1: MCP construction rejects invalid settings and enforces a valid cap", async (t) => {
  const { createMcpAudit } = await import("../agent-home/mcp/audit.js");
  for (const env of [{ VET_AUDIT_TRACKER_MAX_KEYS: "abc" }, { VET_AUDIT_TRACKER_MAX_KEYS: "1000001" },
    { VET_AUDIT_WINDOW_MS: "1" }, { VET_AUDIT_WINDOW_MS: "1e3" }]) {
    assert.throws(() => createMcpAudit(env), InvalidIntegerSetting);
  }
  t.mock.method(console, "error", () => {});
  const { audit } = createMcpAudit({ VET_AUDIT_WINDOW_MS: "10000", VET_AUDIT_TRACKER_MAX_KEYS: "2" });
  for (const sessionId of ["synthetic-a", "synthetic-b", "synthetic-c"]) {
    audit.toolCall({ tool: "list_patients", sessionId });
  }
  assert.equal(audit.trackerStats().keys, 2);
  assert.equal(audit.trackerStats().evictions.capacity, 1);
});

test("#302 integration AC2: each idle tick evicts one real batch at the expiry boundary", async (t) => {
  const { startIdleSweep } = await import("../agent-home/mcp/audit.js");
  let tick;
  t.mock.method(globalThis, "setInterval", (callback) => { tick = callback; return { unref() {} }; });
  t.mock.method(globalThis, "clearInterval", () => {});
  let now = 0;
  const audit = createAudit({ now: () => now, sink() {}, windowMs: 100, sweepBatch: 2 });
  for (const sessionId of ["synthetic-a", "synthetic-b", "synthetic-c"]) {
    audit.toolCall({ tool: "list_patients", sessionId });
  }

  const stop = startIdleSweep(audit, 100);
  now = 99;
  tick();
  assert.equal(audit.trackerStats().keys, 3);
  now = 100;
  tick();
  assert.equal(audit.trackerStats().keys, 1);
  assert.equal(audit.trackerStats().evictions.expired, 2);
  now = 200;
  tick();
  assert.equal(audit.trackerStats().keys, 0);
  assert.equal(audit.trackerStats().evictions.expired, 3);
  stop();
});
