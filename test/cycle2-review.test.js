// Independent cycle 2 review (Claude): adversarial regressions for #17 (workflow tracing) and #25
// (clinic binding) found by reading the integrated code. Each test runs through real boundaries:
// real SQLite stores, real child processes killed with SIGKILL, the real HTTP app over a socket and the
// real MCP SDK stdio server/client. No model, API key or external transport is involved.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createApp } from "../server.js";
import { createStore } from "../lib/store.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createSessionTools } from "../lib/tools.js";
import { WORKFLOW_ACTIONS, agentExecutor, createWorkflowAudit, recoverInterruptedWorkflows } from "../lib/workflowAudit.js";
import { createDeliveryOutbox, createSyntheticTransport, planDelivery } from "../lib/deliveryOutbox.js";
import { browserFetch, createTempStore, issueSession } from "./helpers/app.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MCP_SERVER = path.join(ROOT, "agent-home/mcp/server.js");
const seed = { patients: [{ id: "p-1", name: "Synthetic Cat", species: "cat", owner: { name: "Ari Example", phone: "555-0100" } }] };
const recoveryActor = { type: "system", id: "recovery", clinicId: null, role: "service" };
const staff = { type: "staff", id: "review-staff", clinicId: null, role: "veterinarian" };
const byAction = (list, action) => list.filter((event) => event.action === action);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$)/.test(key)));
const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify(body) });

async function runChild(script, dataDir) {
  const child = spawn(process.execPath, [path.join(ROOT, "test/helpers", script), dataDir], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  child.stderr.on("data", (chunk) => { err += chunk; });
  const [code, signal] = await once(child, "exit");
  return { out, err, code, signal, first: () => JSON.parse(out.split("\n")[0]) };
}

// --- #17 commit-then-death: the mutation is committed, the process dies before the approved terminal ---

test("C2R-17-1 integration (real SIGKILL + SQLite): recovery never records 'cancelled' for a proposal whose approved change was committed", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const dataDir = path.dirname(temp.patientsPath);
  const crashed = await runChild("c2-review-approve-crash-child.js", dataDir);
  assert.equal(crashed.signal, "SIGKILL", crashed.err);
  assert.doesNotMatch(crashed.out, /unreachable/);
  const { runId, proposalId, decisionId } = crashed.first();

  const reader = createStore({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath });
  t.after(() => reader.close());
  assert.equal((await reader.listPatients())[0].name, "Committed Cat", "the approved change was committed before the crash");
  const applied = await reader.listAuditEvents({ requestId: `${proposalId}.apply` });
  assert.equal(applied.length, 1);
  assert.equal(byAction(await reader.listAuditEvents({ limit: 10000 }), WORKFLOW_ACTIONS.proposalTerminal).length, 0, "no terminal before recovery");

  const result = await recoverInterruptedWorkflows({ dataStore: reader, actor: recoveryActor });
  assert.equal(result.closedProposals, 1);
  const all = await reader.listAuditEvents({ limit: 10000 });
  const [terminal] = byAction(all, WORKFLOW_ACTIONS.proposalTerminal);
  assert.equal(terminal.target.id, proposalId);
  assert.equal(terminal.metadata.terminal, "approved", "the durable terminal must agree with the committed change");
  assert.equal(terminal.outcome, "success");
  assert.equal(terminal.metadata.reason, "restart");
  assert.equal(terminal.runId, runId);
  assert.equal(terminal.causationId, decisionId, "the recovered terminal is caused by the committed change's decision");
  assert.deepEqual(terminal.reviewer, applied[0].reviewer, "the reviewer of the committed change is preserved");
  assert.deepEqual(terminal.actor, recoveryActor);
  const [end] = byAction(all, WORKFLOW_ACTIONS.runEnd);
  assert.deepEqual([end.runId, end.metadata.reason], [runId, "restart"]);
});

// --- #17 recovery checkpoint must not pass skipped (live) runs and proposals ---

test("C2R-17-2 integration (real SQLite): a run or proposal skipped as live is still recovered once it is no longer live", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const executor = agentExecutor(null);
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor });
  const run = await workflow.startRun({ initiator: staff, source: "chat" });
  const operation = await workflow.toolStart(run, { tool: "upsert_patient", toolCallId: "call_live" });
  await workflow.proposal({ run, operation, proposalId: "live-proposal-1", tool: "upsert_patient", fields: ["name"] });
  // Later activity after the open run/proposal, so the checkpoint has something to advance past.
  const other = await workflow.startRun({ initiator: staff, source: "intake" });
  await workflow.endRun(other);

  const first = await recoverInterruptedWorkflows({ dataStore: temp.store, actor: recoveryActor, isLive: () => true });
  assert.deepEqual([first.closedRuns, first.closedProposals], [0, 0], "live work is skipped");
  // The process that owned the run dies; a later recovery must still close both.
  const second = await recoverInterruptedWorkflows({ dataStore: temp.store, actor: recoveryActor, isLive: () => false });
  assert.deepEqual([second.closedRuns, second.closedProposals], [1, 1], "skipped work is not orphaned behind the checkpoint");
  const all = await temp.store.listAuditEvents({ limit: 10000 });
  assert.ok(byAction(all, WORKFLOW_ACTIONS.runEnd).some((event) => event.runId === run.runId && event.metadata.reason === "restart"));
  assert.ok(byAction(all, WORKFLOW_ACTIONS.proposalTerminal).some((event) => event.target.id === "live-proposal-1" && event.metadata.terminal === "cancelled"));
  // A third recovery has nothing left to do and must not double close.
  const third = await recoverInterruptedWorkflows({ dataStore: temp.store, actor: recoveryActor });
  assert.deepEqual([third.closedRuns, third.closedProposals], [0, 0]);
});

// --- #17 startup recovery must see the HTTP app's own live turn runs ---

test("C2R-17-3 e2e (real HTTP + SQLite): startup recovery treats an in-progress HTTP chat turn as live and never closes it as 'restart'", async (t) => {
  const temp = await createTempStore(seed);
  const executor = agentExecutor(null);
  const approvals = createApprovalGate({ store: temp.store, executor, timeoutMs: 5000 });
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  let entered;
  const inside = new Promise((resolve) => { entered = resolve; });
  // Deterministic model stand-in: it calls the real list_patients tool, then waits (a slow model turn).
  const getSession = async (sessionId, context, actor, run) => {
    const tools = createSessionTools({ store: temp.store, approvals, workflow: null, sessionId, context, actor, currentRun: () => run });
    return {
      subscribe() { return () => {}; },
      async prompt() { await tools.find((tool) => tool.name === "list_patients").execute("call_1", {}); entered(); await blocked; },
    };
  };
  // No explicit workflow: the app creates its own turn workflow, exactly as server.js start() does.
  const app = createApp({ dataStore: temp.store, approvals, getSession });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { release(); server.closeAllConnections(); server.close(); await temp.close(); });
  const fetch = browserFetch(`http://127.0.0.1:${server.address().port}`);
  const sessionId = await issueSession({ fetch });
  const response = fetch("/api/chat", json({ sessionId, message: "list the cats" }));
  await inside;
  const [started] = byAction(await temp.store.listAuditEvents({ limit: 10000 }), WORKFLOW_ACTIONS.runStart);
  assert.ok(started, "the turn run started");

  // The liveness check start() passes to recovery for this app.
  assert.equal(typeof app.locals.isWorkflowLive, "function", "the app exposes its own run/proposal liveness to startup recovery");
  const result = await recoverInterruptedWorkflows({ dataStore: temp.store, actor: recoveryActor, isLive: app.locals.isWorkflowLive });
  assert.equal(result.closedRuns, 0, "a live HTTP turn is not an interrupted run");
  release();
  assert.equal((await response).status, 200);
  await (await response).text();
  const ends = byAction(await temp.store.listAuditEvents({ limit: 10000 }), WORKFLOW_ACTIONS.runEnd).filter((event) => event.runId === started.runId);
  assert.equal(ends.length, 1);
  assert.equal(ends[0].outcome, "success", "the turn's own end is its only terminal");
});

// --- #25/#17 MCP must re-check the binding when no clinic is configured ---

test("C2R-25-1 e2e (real MCP SDK stdio): an unconfigured MCP process stops serving once another process binds the volume", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const transport = new StdioClientTransport({
    command: process.execPath, args: [MCP_SERVER], cwd: ROOT, stderr: "pipe", env: { ...cleanEnv(), VET_DATA_DIR: path.dirname(temp.patientsPath) },
  });
  let stderr = "";
  transport.stderr.on("data", (chunk) => { stderr += chunk; });
  const client = new Client({ name: "c2-review", version: "1.0.0" });
  const protocolErrors = [];
  client.onerror = (error) => protocolErrors.push(error.message);
  await client.connect(transport);
  t.after(() => client.close().catch(() => {}));
  const local = await client.callTool({ name: "list_patients", arguments: {} });
  assert.match(JSON.stringify(local.content), /Synthetic Cat/, "an unbound local volume serves anonymous local use");

  await temp.store.bindClinic("north"); // another (clinic-configured) process binds the volume
  const after = await client.callTool({ name: "list_patients", arguments: {} });
  assert.doesNotMatch(JSON.stringify(after), /Synthetic Cat|555-0100/, "a bound volume is never served anonymously");
  assert.equal(after.isError, true);
  assert.doesNotMatch(JSON.stringify(after), /north|memory|sqlite/i, "the refusal is generic");
  const write = await client.callTool({ name: "upsert_patient", arguments: { name: "Anonymous Dog", species: "dog" } });
  assert.equal(write.isError, true);
  assert.equal((await temp.store.listPatients()).some((patient) => patient.name === "Anonymous Dog"), false, "nothing is written anonymously");
  assert.deepEqual(protocolErrors, [], "stdout still carries only protocol frames");
  assert.doesNotMatch(stderr, /Synthetic Cat|555-0100/);
});

// --- #17 delivery: a recovered unknown attempt is unknown, not failed ---

test("C2R-17-4 unit: an attempt that recovery resolved as unknown keeps the delivery status unknown but stays retryable", () => {
  const intent = { recipientIds: ["r-1", "r-2"] };
  const attempts = [{ attempt: 1 }];
  const plan = planDelivery({ intent, attempts, outcomes: [{ attempt: 1, delivery: "unknown", deliveredIds: [] }] });
  assert.equal(plan.status, "unknown", "nothing is known to have failed");
  assert.deepEqual(plan.unknownAttempts, [1]);
  assert.deepEqual(plan.openAttempts, [], "recovery resolved the attempt record, so a keyed retry may proceed");
  const open = planDelivery({ intent, attempts, outcomes: [] });
  assert.deepEqual([open.status, open.openAttempts], ["unknown", [1]]);
  const partial = planDelivery({ intent, attempts: [{ attempt: 1 }, { attempt: 2 }], outcomes: [
    { attempt: 1, delivery: "unknown", deliveredIds: [] }, { attempt: 2, delivery: "partial", deliveredIds: ["r-1"] }] });
  assert.equal(partial.status, "partial", "a later attempt with a known result supersedes the unknown one");
});

test("C2R-17-5 integration (real SIGKILL + SQLite): after restart recovery the crashed delivery reads as unknown and a retry completes once per recipient key", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const crashed = await runChild("workflow-crash-child.js", path.dirname(temp.patientsPath));
  assert.equal(crashed.signal, "SIGKILL");
  const reader = createStore({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath });
  t.after(() => reader.close());
  const delivery = { type: "system", id: "delivery", clinicId: null, role: "service" }; // the crashed process's principal
  const keys = new Set();
  const transport = createSyntheticTransport();
  const outbox = createDeliveryOutbox({ dataStore: reader, actor: delivery, transports: { synthetic: transport } });
  assert.equal(await outbox.recoverUnknown({ actor: recoveryActor }), 0, "the dead owner's claim is still unexpired: nothing is declared yet");
  await sleep(250); // the crashed process's 200 ms delivery lease expires
  assert.equal(await outbox.recoverUnknown({ actor: recoveryActor }), 1);
  const history = await outbox.history("notify-crash-1");
  const plan = planDelivery({ intent: { recipientIds: ["r-1", "r-2"] }, ...history });
  assert.equal(plan.status, "unknown", "the crashed attempt is reported as unknown, never failed or delivered");
  // A retry with the same operation goes out under the same per-recipient keys (provider dedupe).
  transport.onSendHook = ({ key }) => keys.add(key);
  const [intent] = byAction(await reader.listAuditEvents({ requestId: "notify-crash-1" }), "delivery.intent");
  const retry = { operationId: "notify-crash-1", channel: "synthetic", recipientIds: ["r-1", "r-2"], runId: intent.runId, initiator: intent.initiator, causationId: intent.causationId };
  const retried = await outbox.deliver(retry);
  assert.equal(retried.status, "delivered");
  assert.deepEqual([...keys].sort(), ["notify-crash-1:r-1", "notify-crash-1:r-2"]);
  const again = await outbox.deliver(retry);
  assert.equal(again.status, "delivered");
  assert.equal(transport.deliveries.length, 2, "a completed operation is never sent again");
});
