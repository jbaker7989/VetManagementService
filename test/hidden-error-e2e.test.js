import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WORKFLOW_ACTIONS } from "../lib/workflowAudit.js";
import { browserFetch, createTempStore, issueSession } from "./helpers/app.js";
import { LEAK, UUID } from "./helpers/hidden-error-fixture.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const hook = path.join(root, "test/helpers/hidden-error-hooks.js");
const headers = { "Content-Type": "application/json", "X-Requested-With": "vet-agent" };

function launch(t, temp, entry, settings = {}) {
  const child = spawn(process.execPath, ["--import", hook, path.join(root, entry)], {
    cwd: temp.directory, stdio: ["pipe", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH, VET_MODE: "development", VET_STORAGE: "sqlite", VET_DATA_DIR: path.dirname(temp.patientsPath),
      DOTENV_CONFIG_PATH: "/dev/null", PI_CODING_AGENT_DIR: path.join(temp.directory, "pi"), ...settings,
    },
  });
  const result = { child, stdout: "", stderr: "" };
  const closed = once(child, "close");
  child.stdout.on("data", (chunk) => { result.stdout += chunk; });
  child.stderr.on("data", (chunk) => { result.stderr += chunk; });
  t.after(async () => { child.kill("SIGKILL"); await closed; await temp.close(); });
  result.stop = async (signal = "SIGTERM") => { if (signal) child.kill(signal); return closed; };
  return result;
}

async function until(fn, signal) {
  for (let i = 0; i < 400; i += 1) {
    const result = await fn();
    if (result) return result;
    await delay(25, undefined, { signal });
  }
  assert.fail("service condition did not become true");
}

async function post(fetch, route, body, signal) {
  return fetch(route, { method: "POST", headers, body: JSON.stringify(body), signal });
}

async function events(response) {
  assert.equal(response.status, 200);
  return (await response.text()).trim().split("\n").map(JSON.parse);
}

test("#252 AC1–AC3 e2e: HTTP chat, intake and approval preserve responses and omit exception text from process output", { timeout: 45000 }, async (t) => {
  const listener = net.createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  const temp = await createTempStore();
  const service = launch(t, temp, "server.js", { HOST: "127.0.0.1", PORT: String(port), SHUTDOWN_TIMEOUT_MS: "5000" });
  const fetch = browserFetch(`http://127.0.0.1:${port}`);
  await until(async () => {
    assert.equal(service.child.exitCode, null, service.stderr);
    return (await fetch("/readyz", { signal: t.signal }).catch(() => null))?.ok;
  }, t.signal);
  const sessionId = await issueSession({ fetch });
  assert.match(sessionId, /^[a-f0-9]{32}$/);
  const submit = (route, body) => post(fetch, `/api/${route}`, { sessionId, ...body }, t.signal);

  assert.deepEqual(await events(await submit("chat", { message: "Start a synthetic chat" })), [
    { type: "session", sessionId },
    { type: "error", message: "The assistant could not finish this request. Try again." },
  ]);
  const [chatRun] = await temp.store.listAuditEvents({ action: WORKFLOW_ACTIONS.runEnd });
  assert.deepEqual({ outcome: chatRun.outcome, metadata: chatRun.metadata }, {
    outcome: "failure", metadata: { source: "chat", reason: "agent_error", toolCount: 0 },
  });
  const [chatRequest] = await temp.store.listAuditEvents({ action: "agent_turn" });

  const preview = await events(await submit("upload", { filename: "synthetic.csv", content: "name,species\nSynthetic Intake Record,cat\n" }));
  const { pendingId } = preview.find((event) => event.type === "preview");
  assert.deepEqual(await events(await submit("upload/confirm", { pendingId })), [
    { type: "session", sessionId },
    { type: "summary", created: 0, updated: 0, skipped: [], patients: [], rejected: [{ row: 1, errors: ["this row could not be read"] }] },
    { type: "done" },
  ]);

  const waiting = submit("chat", { message: "Queue a synthetic proposal" }).then(events);
  waiting.catch(() => {}); // Cleanup may abort the request before the result is awaited.
  const action = await until(async () => {
    const response = await fetch(`/api/actions?sessionId=${sessionId}`, { signal: t.signal });
    assert.equal(response.status, 200);
    return (await response.json())[0];
  }, t.signal);
  const approval = await submit(`actions/${action.id}/approve`, {});
  assert.equal(approval.status, 500);
  assert.equal(await approval.text(), '{"error":"Internal server error"}');
  assert.equal((await waiting).at(-1).type, "done");
  const [decision] = await temp.store.listAuditEvents({ action: "approval_approve" });
  const [failure] = await temp.store.listAuditEvents({ action: "approval_apply" });
  assert.deepEqual({
    outcome: failure.outcome, metadata: failure.metadata, causationId: failure.causationId, requestId: failure.requestId,
  }, {
    outcome: "failure", metadata: { source: "http", decision: "approve", reason: "error" }, causationId: decision.eventId, requestId: decision.requestId,
  });
  assert.deepEqual(await temp.store.listPatients(), []);

  assert.deepEqual(await service.stop(), [1, null], service.stderr);
  const failures = await temp.store.listAuditEvents({ action: "system.snapshot" });
  const shutdown = failures.find((event) => event.metadata.trigger === "shutdown");
  assert.deepEqual({ outcome: shutdown.outcome, metadata: shutdown.metadata }, {
    outcome: "failure", metadata: { source: "system", trigger: "shutdown", reason: "storage_unavailable" },
  });
  assert.doesNotMatch(service.stdout, LEAK);
  assert.doesNotMatch(service.stderr, LEAK);
  assert.ok(service.stderr.includes(`agent turn failed: hidden from client (io_error) class=Error code=EIO correlationId=${chatRequest.requestId}`));
  assert.match(service.stderr, new RegExp(`upload row: hidden from client \\(io_error\\) class=Error code=EIO correlationId=${UUID.source}`));
  assert.ok(service.stderr.includes(`approval apply: hidden from client (io_error) class=Error code=EIO correlationId=${decision.requestId}`));
  assert.ok(service.stderr.includes("shutdown: final snapshot failed: hidden from client (io_error) class=Error code=EIO"));
});

test("#252 AC1–AC3 e2e: MCP proposal failure preserves the protocol result and durable outcome", { timeout: 20000 }, async (t) => {
  const temp = await createTempStore();
  const service = launch(t, temp, "agent-home/mcp/server.js", { VET_CLINIC_ID: "synthetic", VET_MCP_INTEGRATION_ID: "synthetic-mcp" });
  // Use the SDK's stream transport in the parent so both raw child streams can also be observed.
  const transport = new StdioServerTransport(service.child.stdout, service.child.stdin);
  const client = new Client({ name: "synthetic-errors", version: "1.0.0" });
  const protocolErrors = [];
  client.onerror = (error) => protocolErrors.push(error.message);
  await client.connect(transport, { timeout: 10000 });
  const result = await client.callTool({ name: "upsert_patient", arguments: { name: "Synthetic Proposal Record", species: "cat" } });
  assert.deepEqual(result, { isError: true, content: [{ type: "text", text: "Error: The request could not be completed. Nothing was saved." }] });
  assert.deepEqual(protocolErrors, []);
  await client.close();
  service.child.stdin.end();
  assert.deepEqual(await service.stop(null), [0, null], service.stderr);

  const [toolResult] = await temp.store.listAuditEvents({ action: WORKFLOW_ACTIONS.toolResult });
  assert.deepEqual({ outcome: toolResult.outcome, metadata: toolResult.metadata }, {
    outcome: "failure", metadata: { source: "mcp", tool: "upsert_patient", reason: "error" },
  });
  assert.doesNotMatch(service.stdout, LEAK);
  assert.doesNotMatch(service.stderr, LEAK);
  assert.ok(service.stderr.includes(`mcp tool upsert_patient: hidden from client (io_error) class=Error code=EIO correlationId=${toolResult.runId}`));
});
