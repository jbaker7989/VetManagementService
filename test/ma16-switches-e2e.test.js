// #58 MA-16 end-to-end: OIDC staff sign-in, the HTTP API, the background agent worker and the review queue; and a
// production-shaped process start with the environment kill switch.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startAgentWorker } from "../lib/agents/jobs.js";
import { switchClinic, until } from "./helpers/agentSwitches.js";

test("MA-16 end-to-end: an admin pauses, resumes and turns off an agent through the API; drafts, runs and 409s follow", async (t) => {
  const f = await switchClinic(t, { http: true });
  const { "admin-1": admin, "desk-1": desk } = f.people;
  const worker = startAgentWorker(f.jobs, { intervalMs: 10 });
  t.after(() => worker.stop());
  const queue = async () => (await desk.send("GET", `/api/actions?sessionId=${desk.sessionId}`)).body;
  const runs = async (visit) => (await desk.send("GET", `/api/visits/${visit}/agent-runs`)).body;

  assert.equal((await admin.send("PUT", "/api/agents/visit-summary", { state: "paused", reason: "evaluation" })).status, 200);
  await f.save({ id: "v-1", status: "closed" });
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual((await runs("v-1")).filter((r) => r.agentId === "visit-summary").map((r) => r.status), ["held"], "paused: the event is held, not run");
  assert.deepEqual(await queue(), []);
  assert.equal((await desk.send("POST", "/api/visits/v-1/agent-runs", { agentId: "visit-summary" })).status, 409);

  assert.equal((await admin.send("PUT", "/api/agents/visit-summary", { state: "on", reason: "other" })).status, 200);
  const [draft] = await until(async () => { const q = await queue(); return q.length === 1 && q; });
  assert.equal(draft.agent, "visit-summary");
  assert.equal(draft.disabledAgent, undefined, "an ordinary draft is not marked");

  const off = await admin.send("PUT", "/api/agents/visit-summary", { state: "off", reason: "incident" });
  assert.deepEqual([off.status, off.body.state, off.body.previousState], [200, "off", "on"]);
  const rerun = await desk.send("POST", "/api/visits/v-2/agent-runs", { agentId: "visit-summary" });
  assert.deepEqual([rerun.status, rerun.body.error, rerun.body.code], [409, "agent disabled", "agent_disabled"]);
  await f.save({ id: "v-2", status: "closed" });
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual((await runs("v-2")).filter((r) => r.agentId === "visit-summary").map((r) => [r.status, r.reason]), [["skipped", "agent_off"]], "off: the event is kept as skipped");
  assert.equal((await queue()).length, 1, "no new draft");
  const agents = (await desk.send("GET", "/api/agents")).body.agents;
  assert.equal(agents.find((a) => a.id === "visit-summary").state, "off");
  const audit = (await f.switchEvents()).map((e) => [e.actor.id, e.metadata.agentState, e.metadata.switchReason]);
  assert.deepEqual(audit, [["admin-1", "paused", "evaluation"], ["admin-1", "on", "other"], ["admin-1", "off", "incident"]]);
});

test("MA-16 end-to-end: a process started with VET_AGENTS_KILL_SWITCH=true has no agent worker and no Rx agent; a typo stops startup", () => {
  const load = (env) => spawnSync(process.execPath, ["--input-type=module", "-e",
    "const m = await import('./lib/agentSession.js'); console.log(JSON.stringify({ jobs: m.agentJobs !== null, rx: m.rxAgent !== null })); process.exit(0)"],
  { cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8",
    env: { ...process.env, VET_DATA_DIR: "", VET_CLINIC_ID: "", VET_MODE: "", VET_AUTONOMOUS_AGENTS: "true", VET_RX_AGENT_ENABLED: "true", VET_AGENT_PROVIDER: "p", VET_AGENT_MODEL: "m", VET_AGENTS_KILL_SWITCH: "", ...env } });
  const baseline = load({});
  assert.match(baseline.stdout, /\{"jobs":true,"rx":true\}/, baseline.stderr);
  const killed = load({ VET_AGENTS_KILL_SWITCH: "true" });
  assert.match(killed.stdout, /\{"jobs":false,"rx":false\}/, killed.stderr);
  assert.match(load({ VET_AGENTS_KILL_SWITCH: "yes" }).stderr, /VET_AGENTS_KILL_SWITCH must be "true" or "false"/);
});
