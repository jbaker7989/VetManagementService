import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { startMcp } from "./helpers/mcp-audit-tracker-child.js";

test("#302 e2e AC1: the MCP process rejects invalid settings with one reviewed line", { timeout: 15_000 }, async (t) => {
  for (const [name, value, range] of [
    ["VET_AUDIT_TRACKER_MAX_KEYS", "abc", "1 to 1000000"],
    ["VET_AUDIT_WINDOW_MS", "1", "100 to 86400000"],
  ]) {
    const mcp = await startMcp(t, { [name]: value });
    const { code, signal, stderr } = await mcp.close();
    assert.equal(signal, null, stderr);
    assert.equal(code, 1, stderr);
    assert.match(stderr, new RegExp(`^\\d{4}-\\d{2}-\\d{2}T[\\d:.]+Z ${name} must be an integer from ${range}\\n$`));
  }
});

test("#302 e2e AC1/AC2: the real MCP tracker applies its cap and empties while idle", { timeout: 15_000 }, async (t) => {
  const mcp = await startMcp(t, { VET_AUDIT_WINDOW_MS: "100", VET_AUDIT_TRACKER_MAX_KEYS: "36" }, { probe: true });
  await mcp.initialize();
  for (let call = 0; call < 40; call++) await mcp.read();
  const before = await mcp.stats();
  // Advance to the configured expiry boundary. No MCP requests are sent while waiting for the timer.
  await mcp.stats(100);
  await delay(600);
  const after = await mcp.stats();
  const { code, signal, stderr } = await mcp.close();

  assert.equal(after.keys, 0, `expired keys retained while idle: ${JSON.stringify(after)}`);
  assert.equal(after.evictions.expired, before.keys);
  assert.equal(before.keys, 36);
  assert.equal(before.evictions.capacity, 4);
  assert.equal(signal, null, stderr);
  assert.equal(code, 0, stderr);
});
