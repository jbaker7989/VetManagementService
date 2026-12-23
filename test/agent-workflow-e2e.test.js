// #17 end-to-end tests through the normal system entry points:
//  - HTTP /api/chat turn whose session runs the real agent tool wrappers, decided over HTTP approve/reject;
//  - the real MCP SDK stdio server process (agent-home/mcp/server.js) driven by the real SDK client and raw stdio;
//  - the real `node server.js` process: startup recovery, scheduled snapshot and SIGTERM shutdown hooks.
// No live LLM is used: a deterministic driver issues the same tool calls a model would.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createSessionTools } from "../lib/tools.js";
import { WORKFLOW_ACTIONS, agentExecutor, createWorkflowAudit } from "../lib/workflowAudit.js";
import { browserFetch, createTempStore, issueSession } from "./helpers/app.js";
import { createStore } from "../lib/store.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MCP_SERVER = path.join(ROOT, "agent-home/mcp/server.js");
const seed = { patients: [{ id: "p-1", name: "Synthetic Cat", species: "cat", owner: { name: "Ari Example", phone: "555-0100", email: "ari@example.test" } }] };
const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify(body) });
const byAction = (list, action) => list.filter((event) => event.action === action);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitFor = async (check, label, tries = 600) => {
  for (let i = 0; i < tries; i++) {
    const value = await check();
    if (value) return value;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${label}`);
};
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$)/.test(key)));

// Deterministic stand-in for the model only: it drives the real session tools exactly like pi does.
function deterministicSessions({ dataStore, approvals, workflow, script }) {
  return async (sessionId, context, actor, run) => {
    const listeners = new Set();
    const tools = createSessionTools({ store: dataStore, approvals, workflow, sessionId, context, actor, currentRun: () => run });
    const emit = (event) => { for (const listener of listeners) listener(event); };
    return {
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      async prompt() {
        for (const [toolCallId, name, args] of script.shift()) {
          emit({ type: "tool_execution_start", toolCallId, toolName: name, args });
          const result = await tools.find((candidate) => candidate.name === name).execute(toolCallId, args);
          emit({ type: "tool_execution_end", toolCallId, toolName: name, isError: false });
          emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: `${name} done. ` } });
          void result;
        }
      },
    };
  };
}

test("17 e2e AC1/AC3: an HTTP chat turn through real tool wrappers and HTTP approve/reject produces one durable causal graph", async (t) => {
  const temp = await createTempStore(seed);
  const executor = agentExecutor(null);
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor });
  const approvals = createApprovalGate({ store: temp.store, workflow, executor, timeoutMs: 5000 });
  const script = [
    [["call_find", "find_patient", { id: "p-1" }], ["call_upsert", "upsert_patient", { id: "p-1", name: "Approved Cat" }]],
    [["call_reject", "upsert_patient", { id: "p-1", name: "Rejected Cat" }]],
  ];
  const app = createApp({ dataStore: temp.store, approvals, workflow, getSession: deterministicSessions({ dataStore: temp.store, approvals, workflow, script }) });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); server.close(); await temp.close(); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const fetch = browserFetch(url);
  const sessionId = await issueSession({ fetch });

  async function turn(decision) {
    const response = await fetch("/api/chat", json({ sessionId, message: "update the cat" }));
    assert.equal(response.status, 200);
    const body = response.text();
    const [pending] = await waitFor(async () => {
      const listed = await (await fetch(`/api/actions?sessionId=${sessionId}`)).json();
      return listed.length && listed;
    }, "pending action");
    const decided = await fetch(`/api/actions/${pending.id}/${decision}`, json({ sessionId }));
    assert.equal(decided.status, 200);
    const lines = (await body).trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(lines.at(-1).type, "done", JSON.stringify(lines));
    return pending.id;
  }

  const approvedId = await turn("approve");
  const rejectedId = await turn("reject");
  assert.equal((await temp.store.listPatients())[0].name, "Approved Cat");

  const all = await temp.store.listAuditEvents({ limit: 10000 });
  const runs = byAction(all, WORKFLOW_ACTIONS.runStart);
  assert.equal(runs.length, 2, "one server run per agent turn");
  const [firstRun, secondRun] = runs;
  const turns = byAction(all, "agent_turn");
  assert.equal(firstRun.causationId, turns[0].eventId, "run initiation is caused by the durable HTTP turn");
  assert.equal(firstRun.requestId !== turns[0].requestId, true);
  assert.deepEqual(firstRun.actor, executor);
  assert.deepEqual(firstRun.initiator, turns[0].actor);

  const graph = all.filter((event) => event.runId === firstRun.runId);
  const actions = graph.map((event) => event.action);
  for (const expected of [WORKFLOW_ACTIONS.runStart, WORKFLOW_ACTIONS.toolStart, WORKFLOW_ACTIONS.toolResult, WORKFLOW_ACTIONS.proposal,
    "approval_approve", "patient.update", WORKFLOW_ACTIONS.proposalTerminal, WORKFLOW_ACTIONS.runEnd]) {
    assert.ok(actions.includes(expected), `${expected} in run graph: ${actions.join(",")}`);
  }
  const decision = byAction(graph, "approval_approve")[0];
  assert.deepEqual(decision.target, { type: "approval_action", id: approvedId });
  const mutation = byAction(graph, "patient.update")[0];
  assert.equal(mutation.causationId, decision.eventId);
  assert.deepEqual(mutation.actor, executor);
  assert.deepEqual(mutation.reviewer, decision.actor);
  assert.equal(mutation.requestId, `${approvedId}.apply`);
  const terminal = byAction(graph, WORKFLOW_ACTIONS.proposalTerminal)[0];
  assert.equal(terminal.causationId, decision.eventId);
  const end = byAction(graph, WORKFLOW_ACTIONS.runEnd)[0];
  assert.equal(end.outcome, "success");
  assert.equal(end.causationId, firstRun.eventId);
  assert.ok(end.sequence > mutation.sequence);

  const second = all.filter((event) => event.runId === secondRun.runId);
  const rejection = byAction(second, "approval_reject")[0];
  const rejectedTerminal = byAction(second, WORKFLOW_ACTIONS.proposalTerminal)[0];
  assert.deepEqual([rejectedTerminal.target.id, rejectedTerminal.metadata.terminal, rejectedTerminal.outcome], [rejectedId, "rejected", "denied"]);
  assert.equal(rejectedTerminal.causationId, rejection.eventId);
  assert.equal(byAction(second, "patient.update").length, 0);
  for (const secret of ["555-0100", "ari@example.test", "Ari Example", "Rejected Cat", "update the cat"]) {
    assert.equal(JSON.stringify(all).includes(secret), false, secret);
  }
});

function rawMcp(env) {
  const child = spawn(process.execPath, [MCP_SERVER], { cwd: ROOT, env, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  return {
    child, send,
    get stdout() { return stdout; },
    get stderr() { return stderr; },
    frames: () => stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line)),
    exited: new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal }))),
  };
}

const initialize = { id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw-e2e", version: "1.0.0" } } };

test("17 e2e AC2: the real MCP SDK stdio server durably records its run, disclosures and mutations while stdout carries only protocol frames", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const env = { ...cleanEnv(), VET_CLINIC_ID: "north", VET_DATA_DIR: path.dirname(temp.patientsPath), VET_MCP_INTEGRATION_ID: "mcp-qa",
    VET_MCP_API_URL: "http://127.0.0.1:1", VET_MCP_API_TOKEN: "x".repeat(40) };
  const transport = new StdioClientTransport({ command: process.execPath, args: [MCP_SERVER], cwd: ROOT, stderr: "pipe", env });
  let stderr = "";
  transport.stderr.on("data", (chunk) => { stderr += chunk; });
  const client = new Client({ name: "workflow-e2e", version: "1.0.0" });
  const protocolErrors = [];
  client.onerror = (error) => protocolErrors.push(error.message);
  await client.connect(transport);

  const listed = await client.callTool({ name: "list_patients", arguments: {} });
  assert.match(JSON.stringify(listed.content), /Synthetic Cat/);
  const found = await client.callTool({ name: "find_patient", arguments: { id: "p-1" } });
  assert.doesNotMatch(JSON.stringify(found.content), /555-0100/);
  const created = await client.callTool({ name: "upsert_patient", arguments: { name: "Mcp Dog", species: "dog" } });
  assert.equal(created.isError, true, JSON.stringify(created));
  assert.equal((await temp.store.listPatients()).some(patient => patient.name === "Mcp Dog"), false);
  const bulk = await client.callTool({ name: "bulk_intake", arguments: { filename: "rows.csv", content: "name,species\nBulk Bird,bird\n" } });
  assert.equal(bulk.isError, undefined, JSON.stringify(bulk));
  const failed = await client.callTool({ name: "bulk_intake", arguments: { filename: "rows.csv", content: "not,structured" } });
  assert.equal(failed.isError, true);
  await client.close();
  assert.deepEqual(protocolErrors, [], "stdout carried only MCP protocol frames");
  assert.match(stderr, /"event":"tool_call"/, "diagnostics stay on stderr");

  const all = await waitFor(async () => {
    const list = await temp.store.listAuditEvents({ limit: 10000 });
    return byAction(list, WORKFLOW_ACTIONS.runEnd).length && list;
  }, "MCP run end");
  const [start] = byAction(all, WORKFLOW_ACTIONS.runStart);
  const machine = { type: "integration", id: "mcp-qa", clinicId: "north", role: "integration", scopes: ["propose", "read", "upload"] };
  assert.deepEqual(start.actor, machine);
  assert.deepEqual(start.metadata, { source: "mcp" });
  const graph = all.filter((event) => event.runId === start.runId);
  const toolStarts = byAction(graph, WORKFLOW_ACTIONS.toolStart);
  assert.deepEqual(toolStarts.map((event) => event.metadata.tool), ["list_patients", "find_patient", "upsert_patient", "bulk_intake", "bulk_intake"]);
  const results = byAction(graph, WORKFLOW_ACTIONS.toolResult);
  assert.deepEqual(results.map((event) => [event.metadata.tool, event.outcome]),
    [["list_patients", "success"], ["find_patient", "success"], ["upsert_patient", "failure"], ["bulk_intake", "success"], ["bulk_intake", "failure"]]);
  assert.deepEqual(results[0].scope, { collection: "patients", recordIds: ["p-1"], count: 1, truncated: false });
  results.forEach((event, index) => assert.equal(event.causationId, toolStarts[index].eventId));
  const creates = byAction(graph, "patient.create");
  assert.equal(creates.length, 1, "Only bulk intake creates a record; the unreachable approval API cannot write");
  assert.equal(creates[0].causationId, toolStarts[3].eventId);
  assert.equal(results[2].metadata.reason, "error");
  for (const event of graph) assert.deepEqual(event.actor, machine);
  assert.equal(results[4].metadata.reason, "invalid_request");
  assert.equal(byAction(graph, WORKFLOW_ACTIONS.runEnd)[0].causationId, start.eventId);
  for (const secret of ["555-0100", "ari@example.test", "Mcp Dog", "Bulk Bird"]) assert.equal(JSON.stringify(all).includes(secret), false, secret);

  // Raw stdio: every stdout line, including after a bulk intake that logs progress, is a JSON-RPC frame.
  const raw = rawMcp(env);
  raw.send(initialize);
  raw.send({ method: "notifications/initialized" });
  raw.send({ id: 2, method: "tools/call", params: { name: "bulk_intake", arguments: { filename: "more.csv", content: "name,species\nRaw Rabbit,rabbit\n" } } });
  await waitFor(() => raw.stdout.includes('"id":2'), "raw bulk response");
  raw.child.stdin.end();
  await raw.exited;
  const frames = raw.frames();
  assert.ok(frames.every((frame) => frame.jsonrpc === "2.0"), raw.stdout);
  assert.equal(frames.find((frame) => frame.id === 2).result.isError, undefined);
});

test("17 e2e AC2 (+#25 guard): the MCP server refuses a bound volume when VET_CLINIC_ID is missing, before any protocol data", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  await temp.store.bindClinic("north");
  const raw = rawMcp({ ...cleanEnv(), VET_DATA_DIR: path.dirname(temp.patientsPath) });
  raw.send(initialize);
  raw.send({ method: "notifications/initialized" });
  raw.send({ id: 2, method: "tools/call", params: { name: "list_patients", arguments: {} } });
  const exit = await Promise.race([raw.exited, sleep(5000).then(() => "running")]);
  if (exit === "running") raw.child.kill();
  assert.notEqual(exit, "running", "the server must stop instead of serving anonymously");
  assert.notEqual(exit.code, 0);
  assert.doesNotMatch(raw.stdout, /Synthetic Cat/);
  assert.doesNotMatch(raw.stderr, /Synthetic Cat|555-0100|\/memory/);
});

async function freePort() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

test("17 e2e AC2/AC3: the real server process records restart recovery, scheduled snapshots and shutdown under system principals", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const dataDir = path.dirname(temp.patientsPath);
  // A previous process crashes mid-run with a pending proposal and an in-flight delivery attempt.
  const crashed = spawn(process.execPath, [path.join(ROOT, "test/helpers/workflow-crash-child.js"), dataDir], { stdio: ["ignore", "pipe", "pipe"] });
  let crashOut = "";
  crashed.stdout.on("data", (chunk) => { crashOut += chunk; });
  await once(crashed, "exit");
  const { runId, proposalId } = JSON.parse(crashOut.split("\n")[0]);

  const port = await freePort();
  const server = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: temp.directory,
    env: { ...cleanEnv(), VET_DATA_DIR: dataDir, HOST: "127.0.0.1", PORT: String(port), BACKUP_INTERVAL_MS: "150", SHUTDOWN_TIMEOUT_MS: "5000", VET_RECOVERY_INTERVAL_MS: "100" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  server.stdout.on("data", (chunk) => { output += chunk; });
  server.stderr.on("data", (chunk) => { output += chunk; });
  const exited = new Promise((resolve) => server.once("exit", (code, signal) => resolve({ code, signal })));
  t.after(() => { if (server.exitCode === null) server.kill("SIGKILL"); });
  await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/readyz`).catch(() => null))?.status === 200, "server ready");

  const reader = createStore({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath });
  t.after(() => reader.close());
  const list = () => reader.listAuditEvents({ limit: 10000 });
  await waitFor(async () => byAction(await list(), "system.snapshot").length >= 1 && byAction(await list(), WORKFLOW_ACTIONS.recovery).length >= 1, "scheduled snapshot and recovery");
  // The crashed delivery claim is declared unknown by the periodic sweep once its lease has expired.
  await waitFor(async () => byAction(await list(), "delivery.outcome").some((event) => event.target.id === "notify-crash-1"), "unknown delivery outcome");
  server.kill("SIGTERM");
  const exit = await exited;
  assert.equal(exit.code, 0, output);

  const all = await list();
  const recovery = { type: "system", id: "recovery", clinicId: null, role: "service" };
  const backup = { type: "system", id: "backup", clinicId: null, role: "service" };
  const terminal = byAction(all, WORKFLOW_ACTIONS.proposalTerminal).find((event) => event.target.id === proposalId);
  assert.deepEqual([terminal.metadata.terminal, terminal.metadata.reason, terminal.runId], ["cancelled", "restart", runId]);
  assert.deepEqual(terminal.actor, recovery);
  const runEnd = byAction(all, WORKFLOW_ACTIONS.runEnd).find((event) => event.runId === runId);
  assert.equal(runEnd.metadata.reason, "restart");
  const unknown = byAction(all, "delivery.outcome").find((event) => event.target.id === "notify-crash-1");
  assert.equal(unknown.metadata.delivery, "unknown");
  assert.deepEqual(unknown.actor, recovery);
  const snapshots = byAction(all, "system.snapshot");
  assert.ok(snapshots.some((event) => event.metadata.trigger === "scheduled" && event.outcome === "success"));
  assert.ok(snapshots.some((event) => event.metadata.trigger === "shutdown" && event.outcome === "success"));
  for (const event of snapshots) assert.deepEqual(event.actor, backup);
  assert.doesNotMatch(output, /Crash Cat|"action":"system\.snapshot"/, "durable evidence is not printed as log output");
});
