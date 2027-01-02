import assert from "node:assert/strict";
import test from "node:test";
import { auditTrackerSettings } from "../lib/audit.js";

test("#302 unit AC1: MCP shares the web tracker's defaults and explicit settings", async () => {
  const { createMcpAudit } = await import("../agent-home/mcp/audit.js");
  for (const env of [{}, { VET_AUDIT_WINDOW_MS: " ", VET_AUDIT_TRACKER_MAX_KEYS: "" },
    { VET_AUDIT_WINDOW_MS: "150", VET_AUDIT_TRACKER_MAX_KEYS: "5" }]) {
    const { audit, windowMs } = createMcpAudit(env);
    assert.deepEqual({ windowMs, maxTrackedKeys: audit.trackerStats().maxTrackedKeys }, auditTrackerSettings(env));
  }
});

test("#302 unit AC2: the timer is unref'd, runs one sweep per tick and clears on stop", async (t) => {
  const { startIdleSweep } = await import("../agent-home/mcp/audit.js");
  let tick;
  const handle = { unref: t.mock.fn() };
  const setTimer = t.mock.method(globalThis, "setInterval", (callback) => { tick = callback; return handle; });
  const clearTimer = t.mock.method(globalThis, "clearInterval", () => { tick = undefined; });
  const sweepTracker = t.mock.fn();

  const stop = startIdleSweep({ sweepTracker }, 100);
  assert.equal(setTimer.mock.callCount(), 1);
  assert.equal(setTimer.mock.calls[0].arguments[1], 100);
  assert.equal(handle.unref.mock.callCount(), 1);
  assert.equal(sweepTracker.mock.callCount(), 0);
  tick();
  assert.equal(sweepTracker.mock.callCount(), 1);
  tick();
  assert.equal(sweepTracker.mock.callCount(), 2);
  stop();
  assert.deepEqual(clearTimer.mock.calls[0].arguments, [handle]);
  assert.equal(tick, undefined);
});
