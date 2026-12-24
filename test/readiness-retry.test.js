import test from "node:test";
import assert from "node:assert/strict";
import { waitForReady } from "./helpers/readiness.js";

test("#127 unit: post-repair readiness retries stale failures and returns the ready response", async () => {
  let calls = 0;
  const ready = { status: 200, body: "ok" };
  assert.equal(await waitForReady(async signal => {
    assert.ok(signal instanceof AbortSignal);
    return ++calls < 3 ? { status: 503 } : ready;
  }, { delayMs: 1 }), ready);
  assert.equal(calls, 3);
});

test("#127 unit: readiness retries have a bounded deadline", async () => {
  let calls = 0;
  await assert.rejects(waitForReady(async () => { calls++; return { status: 503 }; }, { timeoutMs: 20, delayMs: 1 }), /readiness did not recover/);
  assert.ok(calls >= 1);
});
