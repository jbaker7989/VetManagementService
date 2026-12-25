// #17 integration tests: agent tool wrappers, the approval gate, delivery outbox and restart recovery
// against the REAL SQLite clinic authority (createStore), including a real crashed child process.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTempStore } from "./helpers/app.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createVetTools } from "../lib/tools.js";
import { WORKFLOW_ACTIONS, agentExecutor, createWorkflowAudit, recoverInterruptedWorkflows } from "../lib/workflowAudit.js";
import { createDeliveryOutbox, createSyntheticTransport } from "../lib/deliveryOutbox.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const staff = Object.freeze({ type: "staff", id: "assistant-1", clinicId: null, role: "veterinarian" });
const reviewer = Object.freeze({ type: "staff", id: "reviewer-1", clinicId: null, role: "admin" });
const recoveryActor = Object.freeze({ type: "system", id: "recovery", clinicId: null, role: "service" });
const deliveryActor = Object.freeze({ type: "system", id: "delivery", clinicId: null, role: "service" });
const seed = { patients: [{ id: "p-1", name: "Synthetic Cat", species: "cat", owner: { name: "Ari Example", phone: "555-0100" } }] };

const events = async (store) => store.listAuditEvents({ limit: 10000 });
const byAction = (list, action) => list.filter((event) => event.action === action);
const tool = (tools, name) => tools.find((candidate) => candidate.name === name);
const waitFor = async (check, label = "condition") => {
  for (let i = 0; i < 400; i++) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
};

function agentHarness(store, { timeoutMs = 5000, dataStore = store } = {}) {
  const executor = agentExecutor(null);
  const workflow = createWorkflowAudit({ dataStore, executor });
  const gate = createApprovalGate({ store: dataStore, workflow, executor, timeoutMs });
  let current = null;
  const sessionId = "agent-session";
  const tools = createVetTools(dataStore, (name, params, trace) => gate.propose(sessionId, name, params, "chat", staff, trace), "chat", {
    workflow, currentRun: () => current,
  });
  return {
    executor, workflow, gate, tools, sessionId,
    async begin() { current = await workflow.startRun({ initiator: staff, source: "chat" }); return current; },
  };
}

test("17 integration AC1: an approved agent change links run, tool start, disclosure, proposal, decision and committed mutation in SQLite", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const agent = agentHarness(temp.store);
  const run = await agent.begin();

  const found = await tool(agent.tools, "find_patient").execute("call_find", { id: "p-1" });
  assert.match(found.content[0].text, /Synthetic Cat/);
  assert.doesNotMatch(found.content[0].text, /555-0100/);

  const outcome = tool(agent.tools, "upsert_patient").execute("call_upsert", { id: "p-1", name: "Renamed Cat" });
  const [pending] = await waitFor(async () => { const listed = await agent.gate.list(agent.sessionId); return listed.length && listed; }, "proposal");
  assert.equal((await agent.gate.describe(pending.id)).runId, run.runId);
  // The HTTP route commits the reviewer's decision first; its event causes the mutation.
  const decision = await temp.store.appendAuditEvent({
    action: "approval_approve", actor: reviewer, target: { type: "approval_action", id: pending.id }, runId: run.runId,
    requestId: "http-request-1", metadata: { decision: "approve", source: "http" },
  });
  assert.equal(await agent.gate.approve(agent.sessionId, pending.id, reviewer, { requestId: "http-request-1", causationId: decision.eventId }), true);
  assert.match((await outcome).content[0].text, /Renamed Cat/);

  const all = await events(temp.store);
  const runEvents = all.filter((event) => event.runId === run.runId);
  const [start] = byAction(runEvents, WORKFLOW_ACTIONS.runStart);
  const toolStarts = byAction(runEvents, WORKFLOW_ACTIONS.toolStart);
  const results = byAction(runEvents, WORKFLOW_ACTIONS.toolResult);
  const [proposal] = byAction(runEvents, WORKFLOW_ACTIONS.proposal);
  const [terminal] = byAction(runEvents, WORKFLOW_ACTIONS.proposalTerminal);
  const [mutation] = byAction(runEvents, "patient.update");
  assert.ok(start && proposal && terminal && mutation, "every step of the run is durable under the same runId");
  assert.deepEqual(toolStarts.map((event) => event.metadata.tool), ["find_patient", "upsert_patient"]);
  for (const event of toolStarts) assert.equal(event.causationId, start.eventId);

  const disclosure = results.find((event) => event.metadata.tool === "find_patient");
  assert.deepEqual(disclosure.scope, { collection: "patients", recordIds: ["p-1"], count: 1, truncated: false });
  assert.equal(disclosure.causationId, toolStarts[0].eventId);
  assert.ok(disclosure.sequence < proposal.sequence);

  assert.equal(proposal.causationId, toolStarts[1].eventId);
  assert.deepEqual(proposal.target, { type: "approval_action", id: pending.id });
  assert.deepEqual(proposal.metadata.fields, ["name"]);

  assert.deepEqual(mutation.actor, agent.executor, "the stable agent principal executes the change");
  assert.deepEqual(mutation.initiator, staff);
  assert.deepEqual(mutation.reviewer, reviewer);
  assert.equal(mutation.causationId, decision.eventId, "the committed change is caused by the human decision");
  assert.equal(mutation.requestId, `${pending.id}.apply`, "stable per-operation request id");

  assert.equal(terminal.metadata.terminal, "approved");
  assert.equal(terminal.requestId, pending.id);
  assert.equal(terminal.causationId, decision.eventId);
  assert.deepEqual(terminal.reviewer, reviewer);
  const upsertResult = results.find((event) => event.metadata.tool === "upsert_patient");
  assert.equal(upsertResult.outcome, "success");
  assert.deepEqual(upsertResult.scope.recordIds, ["p-1"]);
  assert.ok(upsertResult.sequence > mutation.sequence);
  for (const secret of ["555-0100", "Ari Example", "Renamed Cat", "Synthetic Cat"]) assert.equal(JSON.stringify(runEvents).includes(secret), false, secret);
});

test("17 integration AC3: reject, expiry, cancellation and an approve-versus-expiry race each settle once with a durable terminal and no mutation", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const agent = agentHarness(temp.store, { timeoutMs: 150 });
  const run = await agent.begin();
  const propose = (name, callId) => tool(agent.tools, "upsert_patient").execute(callId, { name, species: "cat" });

  const rejected = propose("Rejected Cat", "call_reject");
  const cancelled = propose("Cancelled Cat", "call_cancel");
  const expired = propose("Expired Cat", "call_expire");
  const listed = await waitFor(async () => { const listed = await agent.gate.list(agent.sessionId); return listed.length === 3 && listed; }, "three proposals");
  const named = (name) => listed.find((item) => item.summary === `Create patient ${name}`);
  const [toReject, toCancel] = [named("Rejected Cat"), named("Cancelled Cat")];
  assert.equal(await agent.gate.reject(agent.sessionId, toReject.id, reviewer), true);
  assert.equal(await agent.gate.reject(agent.sessionId, toReject.id, reviewer), false, "a second decision finds nothing to settle");
  assert.equal(await agent.gate.cancel(agent.sessionId, toCancel.id, { reason: "cancelled" }), true);
  assert.match((await rejected).content[0].text, /^Change cancelled: staff rejected it\. Nothing was saved\.$/);
  assert.match((await cancelled).content[0].text, /^Change cancelled: /);
  assert.match((await expired).content[0].text, /approval timeout/);

  // Approve and expiry race for the same proposal: exactly one wins.
  const raced = propose("Raced Cat", "call_race");
  const [racing] = await waitFor(async () => { const listed = await agent.gate.list(agent.sessionId); return listed.length === 1 && listed; }, "race proposal");
  await new Promise((resolve) => setTimeout(resolve, 148));
  const approved = await agent.gate.approve(agent.sessionId, racing.id, reviewer, { requestId: "late-request" });
  const raceOutcome = await raced;
  const all = await events(temp.store);
  const terminals = byAction(all, WORKFLOW_ACTIONS.proposalTerminal);
  for (const proposal of byAction(all, WORKFLOW_ACTIONS.proposal)) {
    assert.equal(terminals.filter((event) => event.requestId === proposal.target.id).length, 1, "one terminal per proposal");
  }
  const states = Object.fromEntries(terminals.map((event) => [event.target.id, event.metadata.terminal]));
  assert.equal(states[toReject.id], "rejected");
  assert.equal(states[toCancel.id], "cancelled");
  assert.equal(Object.values(states).filter((state) => state === "expired").length >= 1, true);
  assert.equal(states[racing.id], approved ? "approved" : "expired");
  assert.equal(/Raced Cat/.test(raceOutcome.content[0].text), approved);
  const names = (await temp.store.listPatients()).map((patient) => patient.name).sort();
  assert.deepEqual(names, approved ? ["Raced Cat", "Synthetic Cat"] : ["Synthetic Cat"]);
  for (const event of terminals) {
    assert.equal(event.runId, run.runId);
    assert.ok(["success", "denied", "failure"].includes(event.outcome));
  }
  assert.equal(terminals.find((event) => event.target.id === toReject.id).outcome, "denied");
  assert.deepEqual(terminals.find((event) => event.target.id === toReject.id).reviewer, reviewer);
});

test("17 integration AC1: audit outage withholds disclosed data, blocks proposals from ever mutating and never hangs an approval", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  let outage = false;
  const failActions = new Set();
  const flaky = {
    ...temp.store,
    appendAuditEvent: async (input) => {
      if (outage || failActions.has(input.action)) throw new Error("SQLITE_IOERR: disk I/O error at /var/clinic/authority.sqlite");
      return temp.store.appendAuditEvent(input);
    },
  };
  const agent = agentHarness(temp.store, { dataStore: flaky });
  await agent.begin();

  outage = true;
  const read = await tool(agent.tools, "find_patient").execute("call_outage", { id: "p-1" });
  assert.doesNotMatch(read.content[0].text, /Synthetic Cat|Ari/, "no protected data without a committed disclosure");
  assert.match(read.content[0].text, /Audit storage unavailable/);
  assert.doesNotMatch(read.content[0].text, /SQLITE|\/var\//);

  // The tool start commits, then the store is lost before the proposal commits.
  outage = false;
  failActions.add(WORKFLOW_ACTIONS.proposal);
  const lost = await tool(agent.tools, "upsert_patient").execute("call_lost", { id: "p-1", name: "Never Saved" });
  assert.match(lost.content[0].text, /^Change cancelled: /);
  assert.equal((await agent.gate.list(agent.sessionId)).length, 0, "an unrecorded proposal cannot be approved");
  assert.equal(byAction(await events(temp.store), WORKFLOW_ACTIONS.toolStart).length, 1);

  // The decision and mutation commit, but the terminal record fails: the promise still settles and the record is withheld.
  failActions.clear();
  const withheld = tool(agent.tools, "upsert_patient").execute("call_withheld", { id: "p-1", name: "Saved Quietly" });
  const [pending] = await waitFor(async () => { const listed = await agent.gate.list(agent.sessionId); return listed.length && listed; }, "proposal");
  await agent.gate.whenRecorded(pending.id);
  const realAppend = flaky.appendAuditEvent;
  flaky.appendAuditEvent = async (input) => {
    if (input.action === WORKFLOW_ACTIONS.proposalTerminal || input.action === WORKFLOW_ACTIONS.toolResult) throw new Error("SQLITE_FULL");
    return realAppend(input);
  };
  assert.equal(await agent.gate.approve(agent.sessionId, pending.id, reviewer), true);
  const settled = await Promise.race([withheld, new Promise((resolve) => setTimeout(() => resolve("hung"), 2000))]);
  assert.notEqual(settled, "hung");
  assert.doesNotMatch(settled.content[0].text, /Saved Quietly|Ari/);
  assert.match(settled.content[0].text, /saved|withheld/i);
  assert.equal((await temp.store.listPatients())[0].name, "Saved Quietly", "the committed change itself is durable");
  assert.equal(byAction(await events(temp.store), "patient.update").length, 1);
});

test("17 integration AC3: tool failures are durable closed-code outcomes without raw error text", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const broken = { ...temp.store, listVisits: async () => { throw new Error("ENOENT /private/visits.json owner 555-0100"); } };
  const agent = agentHarness(temp.store, { dataStore: broken });
  const run = await agent.begin();
  const result = await tool(agent.tools, "list_visits").execute("call_visits", {});
  assert.match(result.content[0].text, /failed/i);
  assert.doesNotMatch(result.content[0].text, /ENOENT|555-0100|private/);
  const failure = byAction(await events(temp.store), WORKFLOW_ACTIONS.toolResult).find((event) => event.runId === run.runId);
  assert.equal(failure.outcome, "failure");
  assert.deepEqual(failure.metadata, { reason: "error", source: "chat", tool: "list_visits" });
  await agent.workflow.endRun(run, { outcome: "failure", reason: "error" });
  const [end] = byAction(await events(temp.store), WORKFLOW_ACTIONS.runEnd);
  assert.equal(end.outcome, "failure");
  assert.equal(end.runId, run.runId);
});

test("17 integration AC2/AC3: delivery intent is durable before the side effect, partial completion retries only unresolved recipients and duplicates dedupe", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const transport = createSyntheticTransport({ failOnce: ["r-2"] });
  const order = [];
  // Every audit append is observed, including those committed inside the exclusive claim transaction.
  const recording = {
    ...temp.store,
    appendAuditEvent: async (input, options) => { order.push(input.action); return temp.store.appendAuditEvent(input, options); },
    leaseTransaction: (work) => temp.store.leaseTransaction((h) => work({ ...h, append: async (input) => { order.push(input.action); return await h.append(input); } })),
  };
  transport.onSendHook = () => order.push("send");
  const outbox = createDeliveryOutbox({ dataStore: recording, actor: deliveryActor, transports: { synthetic: transport } });
  const request = { operationId: "notify-1", channel: "synthetic", recipientIds: ["r-1", "r-2", "r-3"], initiator: staff };

  const first = await outbox.deliver(request);
  assert.equal(first.status, "partial");
  assert.deepEqual(first.delivered, ["r-1", "r-3"]);
  assert.deepEqual(first.remaining, ["r-2"]);
  assert.deepEqual(order.slice(0, 3), ["delivery.intent", "delivery.attempt", "send"], "intent and attempt are durable before any side effect");

  const second = await outbox.deliver(request);
  assert.equal(second.status, "delivered");
  assert.deepEqual(transport.deliveries.map(({ recipientId }) => recipientId), ["r-1", "r-3", "r-2"], "only the unresolved recipient is retried");
  const third = await outbox.deliver(request);
  assert.equal(third.status, "delivered");
  assert.equal(transport.deliveries.length, 3, "a completed operation id is never sent again");
  await assert.rejects(outbox.deliver({ ...request, recipientIds: ["r-9"] }), { code: "REQUEST_CONFLICT" });

  const unsupported = await outbox.deliver({ operationId: "email-1", channel: "email", recipientIds: ["p-1"], initiator: staff });
  assert.deepEqual(unsupported, { status: "unsupported", delivered: [], remaining: ["p-1"] });

  const all = await events(temp.store);
  const [intent] = byAction(all, "delivery.intent").filter((event) => event.target.id === "notify-1");
  assert.deepEqual(intent.actor, deliveryActor);
  assert.deepEqual(intent.initiator, staff);
  assert.deepEqual(intent.scope.recordIds, ["r-1", "r-2", "r-3"]);
  const outcomes = byAction(all, "delivery.outcome").filter((event) => event.target.id === "notify-1");
  assert.deepEqual(outcomes.map((event) => [event.metadata.delivery, event.outcome, event.metadata.attempt]), [["partial", "failure", 1], ["delivered", "success", 2]]);
  for (const outcome of outcomes) assert.equal(outcome.causationId, intent.eventId);
  const refused = byAction(all, "delivery.intent").find((event) => event.target.id === "email-1");
  assert.equal(refused.outcome, "denied");
  assert.deepEqual(refused.metadata, { channel: "email", reason: "unsupported", source: "system" });
  assert.equal(byAction(all, "delivery.outcome").some((event) => event.target.id === "email-1"), false, "an unsupported email is never reported as sent");
});

test("17 integration AC2/AC3: a crashed process leaves explicit unknown delivery and restart recovery closes its run and proposal exactly once", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const child = spawn(process.execPath, [path.join(HERE, "helpers/workflow-crash-child.js"), path.dirname(temp.patientsPath)], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const [, signal] = await new Promise((resolve) => child.once("exit", (...args) => resolve(args)));
  assert.equal(signal, "SIGKILL", stderr);
  assert.doesNotMatch(stdout, /unreachable/);
  const { runId, proposalId } = JSON.parse(stdout.split("\n")[0]);

  const before = await events(temp.store);
  assert.equal(byAction(before, "delivery.attempt").length, 1);
  assert.equal(byAction(before, "delivery.outcome").length, 0);
  assert.equal(byAction(before, WORKFLOW_ACTIONS.proposalTerminal).length, 0);

  const recovered = await recoverInterruptedWorkflows({ dataStore: temp.store, actor: recoveryActor, sources: ["chat", "intake"] });
  assert.deepEqual({ runs: recovered.closedRuns, proposals: recovered.closedProposals }, { runs: 1, proposals: 1 });
  const outbox = createDeliveryOutbox({ dataStore: temp.store, actor: deliveryActor, transports: {} });
  await new Promise((resolve) => setTimeout(resolve, 250)); // the dead owner's 200 ms delivery claim expires first
  assert.equal(await outbox.recoverUnknown({ actor: recoveryActor }), 1);
  // A second restart finds nothing left to close.
  const again = await recoverInterruptedWorkflows({ dataStore: temp.store, actor: recoveryActor, sources: ["chat", "intake"] });
  assert.deepEqual({ runs: again.closedRuns, proposals: again.closedProposals }, { runs: 0, proposals: 0 });
  assert.equal(await outbox.recoverUnknown({ actor: recoveryActor }), 0);

  const after = await events(temp.store);
  const [terminal] = byAction(after, WORKFLOW_ACTIONS.proposalTerminal);
  assert.equal(terminal.target.id, proposalId);
  assert.equal(terminal.runId, runId);
  assert.deepEqual(terminal.actor, recoveryActor);
  assert.deepEqual(terminal.metadata, { reason: "restart", source: "recovery", terminal: "cancelled" });
  const [end] = byAction(after, WORKFLOW_ACTIONS.runEnd);
  assert.deepEqual([end.runId, end.outcome, end.metadata.reason], [runId, "failure", "restart"]);
  const [unknown] = byAction(after, "delivery.outcome");
  assert.equal(unknown.metadata.delivery, "unknown");
  assert.equal(unknown.outcome, "failure");
  assert.deepEqual(unknown.actor, recoveryActor);
  assert.equal(byAction(after, WORKFLOW_ACTIONS.recovery).length, 2);
  assert.deepEqual((await temp.store.listPatients()).map((patient) => patient.name), ["Synthetic Cat"], "the interrupted proposal never mutated");
});
