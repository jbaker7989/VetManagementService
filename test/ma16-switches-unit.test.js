// #58 MA-16 unit: per-clinic agent states, reasons, the kill switch's precedence and the 409 contract.
import test from "node:test";
import assert from "node:assert/strict";
import {
  AGENT_STATES, SWITCH_REASONS, AGENT_DISABLED, readAgentState, validateSwitchChange, agentKillSwitch, effectiveAgentState, enqueueStatus, switchPatch,
} from "../lib/agents/switches.js";
import { claimJob } from "../lib/agents/jobs.js";
import { validateMetadata } from "../lib/auditEvents.js";

test("MA-16 unit: readAgentState fails closed", () => {
  assert.deepEqual([...AGENT_STATES], ["off", "on", "paused"]);
  for (const state of AGENT_STATES) assert.equal(readAgentState(state), state);
  for (const raw of [undefined, null, "", "ON", "enabled", "true", 1, {}]) assert.equal(readAgentState(raw), "off", String(raw));
});

test("MA-16 unit: validateSwitchChange requires a known state and a closed-vocabulary reason", () => {
  assert.ok(SWITCH_REASONS.includes("incident") && SWITCH_REASONS.includes("other"));
  assert.deepEqual(validateSwitchChange({ state: "paused", reason: "incident" }), { state: "paused", reason: "incident" });
  for (const body of [{ state: "paused" }, { state: "on", reason: "" }, { state: "on", reason: "because Rex bit someone" }, { state: "stopped", reason: "incident" },
    { enabled: true }, { state: "on", reason: "incident", extra: 1 }, null, "on"]) {
    assert.throws(() => validateSwitchChange(body), { status: 400 }, JSON.stringify(body));
  }
});

test("MA-16 unit: the kill switch is strict", () => {
  assert.equal(agentKillSwitch({}), false);
  assert.equal(agentKillSwitch({ VET_AGENTS_KILL_SWITCH: "" }), false);
  assert.equal(agentKillSwitch({ VET_AGENTS_KILL_SWITCH: "false" }), false);
  assert.equal(agentKillSwitch({ VET_AGENTS_KILL_SWITCH: "true" }), true);
  for (const raw of ["TRUE", "1", "yes", "on"]) assert.throws(() => agentKillSwitch({ VET_AGENTS_KILL_SWITCH: raw }), /VET_AGENTS_KILL_SWITCH must be "true" or "false"/);
});

test("MA-16 unit: effective state precedence matrix — the kill switch beats every clinic setting", () => {
  for (const clinicState of AGENT_STATES) {
    assert.deepEqual(effectiveAgentState(clinicState, { killSwitch: true }), { state: "off", cause: "kill_switch" });
    assert.deepEqual(effectiveAgentState(clinicState, { killSwitch: false }), { state: clinicState, cause: clinicState === "on" ? null : "clinic" });
  }
  assert.deepEqual(effectiveAgentState("garbage", { killSwitch: false }), { state: "off", cause: "clinic" });
});

test("MA-16 unit: new events are queued, held or skipped by effective state", () => {
  assert.deepEqual(enqueueStatus({ state: "on", cause: null }), { owner: "open", status: "queued" });
  assert.deepEqual(enqueueStatus({ state: "paused", cause: "clinic" }), { owner: "open", status: "held" });
  assert.deepEqual(enqueueStatus({ state: "off", cause: "clinic" }), { owner: null, status: "skipped", reason: "agent_off" });
  assert.deepEqual(enqueueStatus({ state: "off", cause: "kill_switch" }), { owner: null, status: "skipped", reason: "kill_switch" });
});

test("MA-16 unit: switchPatch cancels on off, holds on pause, resumes on on, and leaves running work alone", () => {
  const at = 5_000;
  const queued = { status: "queued", visitId: "v-1", nextAt: 10 };
  const deferred = { status: "deferred", visitId: "v-1", nextAt: 9_999, deferredAt: 1 };
  const held = { status: "held", heldFrom: "deferred", visitId: "v-1", nextAt: 9_999, deferredAt: 1 };
  const running = { status: "running", visitId: "v-1", claim: "c" };
  assert.deepEqual(switchPatch(queued, "off", at), { owner: "v-1", data: { ...queued, status: "skipped", reason: "agent_off" } });
  assert.deepEqual(switchPatch(held, "off", at), { owner: "v-1", data: { ...held, status: "skipped", reason: "agent_off" } });
  assert.deepEqual(switchPatch(queued, "paused", at), { owner: "open", data: { ...queued, status: "held", heldFrom: "queued" } });
  assert.deepEqual(switchPatch(deferred, "paused", at), { owner: "open", data: { ...deferred, status: "held", heldFrom: "deferred" } });
  const resumed = switchPatch(held, "on", at);
  assert.equal(resumed.data.status, "deferred");
  assert.equal(resumed.data.nextAt, 9_999, "a resume never brings a wait forward (#57 #258)");
  assert.equal(switchPatch({ ...held, nextAt: 10 }, "on", at).data.nextAt, at, "work already due is due at once");
  assert.equal("heldFrom" in resumed.data, false);
  for (const state of ["off", "on", "paused"]) assert.equal(switchPatch(running, state, at), null, `running stays in flight (${state})`);
  assert.equal(switchPatch(queued, "on", at), null);
  assert.equal(switchPatch({ status: "drafted" }, "off", at), null);
});

test("MA-16 unit: a held job is never claimed, however old or due", () => {
  const job = { status: "held", heldFrom: "queued", nextAt: 0, queuedAt: 0, attempts: 0, leaseUntil: null };
  assert.equal(claimJob(job, 10 ** 12, 1000), null);
});

test("MA-16 unit: AGENT_DISABLED is the 409 'agent disabled' body, and switch audit metadata is value-free", () => {
  assert.deepEqual(AGENT_DISABLED("bill-draft", "paused"), { status: 409, body: { error: "agent disabled", code: "agent_disabled", agentId: "bill-draft", state: "paused" } });
  assert.deepEqual(validateMetadata({ agentState: "paused", previousState: "on", switchReason: "incident", count: 2 }), { agentState: "paused", previousState: "on", switchReason: "incident", count: 2 });
  assert.throws(() => validateMetadata({ switchReason: "free text" }));
  assert.throws(() => validateMetadata({ agentState: "stopped" }));
});
