// PR #168 review: a specialist model turn that times out must be aborted, as the Rx agent's is (#84).
import test from "node:test";
import assert from "node:assert/strict";
import { runSpecialistModel } from "../lib/agents/specialistSession.js";

const hanging = (calls) => async () => ({
  subscribe() { return () => {}; },
  prompt() { calls.push("prompt"); return new Promise(() => {}); },
  async abort() { calls.push("abort"); },
  dispose() { calls.push("dispose"); },
});

test("specialist timeout aborts the model turn before disposing the session", async () => {
  const calls = [];
  await assert.rejects(runSpecialistModel({ agentId: "triage", prompt: "x" }, { sessionFactory: hanging(calls), timeoutMs: 30 }), /timed out/);
  assert.deepEqual(calls, ["prompt", "abort", "dispose"]);
});

