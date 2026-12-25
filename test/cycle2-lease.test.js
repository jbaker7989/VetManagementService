// #17 completion contract (cycle-2-recovery-and-delivery-contract.md): persisted leases with fencing,
// MCP crash recovery, per-source recovery progress and exclusive cross-process delivery claims.
// Real SQLite shared by real processes, real MCP SDK stdio servers, SIGKILL/SIGSTOP. Timings are
// injected (short leases); the persistence, fencing and transport-claim boundaries are never mocked.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { decideDeliveryClaim, leaseStatus } from "../lib/leases.js";
import { WORKFLOW_ACTIONS, agentExecutor, createWorkflowAudit, recoverExpiredRuns, recoverInterruptedWorkflows } from "../lib/workflowAudit.js";
import { createTempStore } from "./helpers/app.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MCP_SERVER = path.join(ROOT, "agent-home/mcp/server.js");
const seed = { patients: [{ id: "p-1", name: "Synthetic Cat", species: "cat", owner: { name: "Ari Example", phone: "555-0100" } }] };
const recoveryActor = { type: "system", id: "recovery", clinicId: null, role: "service" };
const machine = { type: "integration", id: "mcp-lease", clinicId: null, role: "integration" };
const byAction = (list, action) => list.filter((event) => event.action === action);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$)/.test(key)));
const waitFor = async (check, label, tries = 500) => {
  for (let i = 0; i < tries; i++) {
    const value = await check();
    if (value) return value;
    await sleep(20);
  }
  throw new Error(`timed out waiting for ${label}`);
};
const helper = (name) => path.join(ROOT, "test/helpers", name);
function child(script, args) {
  const proc = spawn(process.execPath, [helper(script), ...args], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  proc.stdout.on("data", (chunk) => { out += chunk; });
  proc.stderr.on("data", (chunk) => { err += chunk; });
  const exited = once(proc, "exit").then(([code, signal]) => ({ code, signal }));
  return { proc, exited, get out() { return out; }, get err() { return err; }, lines: () => out.split("\n").filter(Boolean).map((line) => JSON.parse(line)) };
}
const witnessLines = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);

// --- unit: pure lease and delivery-claim decisions ---

test("C2L unit: lease status and delivery-claim decisions (live, expired, released, recovered; busy, attempt, done)", () => {
  const row = { owner: "o-1", fence: 3, state: "held", expiresAt: 1000 };
  assert.equal(leaseStatus(null, 500), "absent");
  assert.equal(leaseStatus(row, 999), "live");
  assert.equal(leaseStatus(row, 1000), "expired", "expiry is inclusive: at expires_at the lease is dead");
  assert.equal(leaseStatus({ ...row, state: "released" }, 10), "released");
  assert.equal(leaseStatus({ ...row, state: "recovered" }, 10), "recovered");
  const plan = (status, nextAttempt = 2) => ({ status, nextAttempt, remaining: status === "delivered" ? [] : ["r-2"], openAttempts: [] });
  assert.equal(decideDeliveryClaim({ lease: "live", plan: plan("partial") }), "busy", "another owner's live lease: never call the transport");
  assert.equal(decideDeliveryClaim({ lease: "expired", plan: plan("unknown") }), "attempt", "after an explicit unknown, a keyed retry may proceed");
  assert.equal(decideDeliveryClaim({ lease: "released", plan: plan("delivered") }), "done");
  assert.equal(decideDeliveryClaim({ lease: "absent", plan: plan("pending", 1) }), "attempt");
  assert.equal(decideDeliveryClaim({ lease: "released", plan: plan("partial", 21) }), "exhausted");
  assert.equal(decideDeliveryClaim({ lease: "absent", plan: { ...plan("unknown"), openAttempts: [1] } }), "unresolved",
    "an attempt with no outcome must be recorded unknown before any retry");
});

// --- integration: fencing and expired-versus-renew races on real SQLite ---

test("C2L integration: an expired lease cannot be renewed or written under; recovery claims it exactly once even when raced", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor: machine, leaseMs: 100 });
  const run = await workflow.startRun({ initiator: machine, source: "mcp" });
  await workflow.renewRun(run); // a live lease renews
  const op = await workflow.toolStart(run, { tool: "list_patients" });
  assert.ok(op.operationId);
  await sleep(160);
  await assert.rejects(workflow.renewRun(run), (error) => error.code === "LEASE_FENCED", "an expired lease is dead, never revived");
  const before = (await temp.store.listAuditEvents({ limit: 10000 })).length;
  await assert.rejects(workflow.toolStart(run, { tool: "list_patients" }), (error) => error.code === "LEASE_FENCED");
  await assert.rejects(temp.store.upsertPatient({ name: "Fenced Dog", species: "dog" }, { source: "mcp", actor: machine, runId: run.runId, lease: run.lease }),
    (error) => error.code === "LEASE_FENCED");
  assert.equal((await temp.store.listAuditEvents({ limit: 10000 })).length, before, "nothing is written under a fenced run");
  assert.equal((await temp.store.listPatients()).some((p) => p.name === "Fenced Dog"), false);

  // Two real recovery processes race the same expired lease.
  const startAt = String(Date.now() + 800);
  const racers = [0, 1].map(() => child("recover-runs-child.js", [path.dirname(temp.patientsPath), startAt]));
  for (const racer of racers) assert.equal((await racer.exited).code, 0, racer.err);
  const counts = racers.map((racer) => racer.lines()[0].closed);
  assert.equal(counts[0] + counts[1], 1, "exactly one recoverer closes the run");
  const ends = byAction(await temp.store.listAuditEvents({ limit: 10000 }), WORKFLOW_ACTIONS.runEnd).filter((e) => e.runId === run.runId);
  assert.equal(ends.length, 1);
  assert.deepEqual([ends[0].outcome, ends[0].metadata.reason, ends[0].metadata.source], ["failure", "lease_expired", "recovery"]);
  assert.deepEqual(ends[0].actor, recoveryActor);
  assert.deepEqual(ends[0].initiator, machine);
  assert.equal(await recoverExpiredRuns({ dataStore: temp.store, actor: recoveryActor }), 0, "repeated recovery is a no-op");
  await assert.rejects(workflow.endRun(run), (error) => error.code === "LEASE_FENCED", "the fenced owner cannot add a second end");
});

test("C2L integration: per-source recovery progress never hides MCP work, and only expired MCP leases are recovered", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const dataDir = path.dirname(temp.patientsPath);
  // A live MCP connection in another process keeps renewing; a second one is SIGKILLed.
  const live = child("run-lease-child.js", [dataDir, "renew", "300"]);
  t.after(() => live.proc.kill("SIGKILL"));
  const killed = child("run-lease-child.js", [dataDir, "kill", "300"]);
  assert.equal((await killed.exited).signal, "SIGKILL");
  const [{ runId: liveRun }] = await waitFor(() => live.lines().length && live.lines(), "live run");
  const [{ runId: deadRun }] = killed.lines();
  // A chat/intake recovery advances only its own checkpoint, past both MCP runs.
  const chat = createWorkflowAudit({ dataStore: temp.store, executor: agentExecutor(null) });
  await chat.endRun(await chat.startRun({ initiator: machine, source: "chat" }));
  await recoverInterruptedWorkflows({ dataStore: temp.store, actor: recoveryActor });
  const [checkpoint] = byAction(await temp.store.listAuditEvents({ limit: 10000 }), WORKFLOW_ACTIONS.recovery);
  assert.equal(checkpoint.target.id, "chat.intake", "recovery progress is recorded per source set");

  assert.equal(await recoverExpiredRuns({ dataStore: temp.store, actor: recoveryActor }), 0, "an unexpired crashed lease is not yet recovered");
  await sleep(450);
  assert.equal(await recoverExpiredRuns({ dataStore: temp.store, actor: recoveryActor }), 1, "the expired crashed run is recovered after the chat checkpoint passed it");
  const ends = byAction(await temp.store.listAuditEvents({ limit: 10000 }), WORKFLOW_ACTIONS.runEnd);
  assert.equal(ends.filter((e) => e.runId === deadRun).length, 1);
  assert.equal(ends.filter((e) => e.runId === liveRun).length, 0, "the renewing live MCP run stays open");
  assert.equal(live.proc.exitCode, null, "the live holder was never fenced");
});

// --- integration: exclusive delivery attempt across real processes ---

test("C2L integration: concurrent processes contend for one delivery; only the claim owner calls the transport", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const dataDir = path.dirname(temp.patientsPath);
  const witness = path.join(dataDir, "witness.log");
  const startAt = String(Date.now() + 1500);
  const contenders = Array.from({ length: 4 }, () => child("delivery-claim-child.js", [dataDir, witness, "race", "5000", startAt]));
  const exits = await Promise.all(contenders.map((c) => c.exited));
  exits.forEach((exit, i) => assert.equal(exit.code, 0, contenders[i].err));
  const statuses = contenders.map((c) => c.lines()[0].status);
  const sends = witnessLines(witness);
  assert.deepEqual(sends.map((line) => line.split(" ")[1]).sort(), ["claim-op-1:r-1", "claim-op-1:r-2", "claim-op-1:r-3"], "each recipient is sent once");
  assert.equal(new Set(sends.map((line) => line.split(" ")[0])).size, 1, "a single process owned the attempt");
  assert.ok(statuses.every((status) => ["delivered", "in_progress"].includes(status)), statuses.join(","));
  const events = await temp.store.listAuditEvents({ limit: 10000 });
  assert.equal(byAction(events, "delivery.attempt").length, 1, "one exclusive attempt, not a replayed shared one");
  assert.equal(byAction(events, "delivery.outcome").length, 1);
});

test("C2L integration: SIGKILL after the claim leaves the attempt owned until expiry, then unknown is recorded before one keyed retry of unresolved recipients", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const dataDir = path.dirname(temp.patientsPath);
  const witness = path.join(dataDir, "witness.log");
  const crashed = child("delivery-claim-child.js", [dataDir, witness, "crash", "600"]);
  assert.equal((await crashed.exited).signal, "SIGKILL");
  assert.deepEqual(witnessLines(witness).map((line) => line.split(" ")[1]), ["claim-op-1:r-1"]);

  // While the dead owner's lease is unexpired nobody may send or declare the outcome.
  const early = child("delivery-claim-child.js", [dataDir, witness, "race", "600"]);
  assert.equal((await early.exited).code, 0, early.err);
  assert.equal(early.lines()[0].status, "in_progress");
  assert.equal(witnessLines(witness).length, 1, "a contender never calls the transport while the claim is live");
  assert.equal(byAction(await temp.store.listAuditEvents({ limit: 10000 }), "delivery.outcome").length, 0);

  await sleep(700);
  const retry = child("delivery-claim-child.js", [dataDir, witness, "race", "600"]);
  assert.equal((await retry.exited).code, 0, retry.err);
  assert.equal(retry.lines()[0].status, "delivered");
  const events = await temp.store.listAuditEvents({ limit: 10000 });
  const attempts = byAction(events, "delivery.attempt");
  const outcomes = byAction(events, "delivery.outcome");
  assert.equal(attempts.length, 2);
  const unknown = outcomes.find((e) => e.requestId === "claim-op-1.a1");
  assert.equal(unknown.metadata.delivery, "unknown", "the crashed attempt is explicit unknown, never failed or delivered");
  assert.ok(unknown.sequence < attempts[1].sequence, "unknown is durable before the retry attempt");
  assert.deepEqual(attempts[1].scope.recordIds, ["r-1", "r-2", "r-3"], "nothing is known delivered, so all recipients are unresolved");
  const keys = witnessLines(witness).map((line) => line.split(" ")[1]);
  assert.deepEqual(keys, ["claim-op-1:r-1", "claim-op-1:r-1", "claim-op-1:r-2", "claim-op-1:r-3"],
    "the retry reuses stable per-recipient provider keys (r-1 duplicate is suppressible by the provider; not exactly-once)");
  const again = child("delivery-claim-child.js", [dataDir, witness, "race", "600"]);
  await again.exited;
  assert.equal(again.lines()[0].status, "delivered");
  assert.equal(witnessLines(witness).length, 4, "a completed operation is never sent again");
});

// --- e2e: real MCP SDK stdio servers with heartbeats, SIGKILL, SIGSTOP fencing and restart recovery ---

test("C2L e2e: MCP heartbeats keep a connection open; a SIGKILLed connection is recovered by the next MCP start once its lease expires; a stalled one is fenced", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  // Test lease (production default 30 s is unchanged): long enough that A's heartbeat (every LEASE_MS / 3) survives
  // ~1 s of scheduler starvation while three MCP children start on a loaded runner, short enough to expire quickly.
  // Expiry is then OBSERVED on the store's lease rows instead of assumed from a fixed sleep.
  const LEASE_MS = 1500;
  const env = { ...cleanEnv(), VET_DATA_DIR: path.dirname(temp.patientsPath), VET_WORKFLOW_LEASE_MS: String(LEASE_MS) };
  const connect = async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args: [MCP_SERVER], cwd: ROOT, stderr: "pipe", env });
    let stderr = "";
    transport.stderr.on("data", (chunk) => { stderr += chunk; });
    const client = new Client({ name: "lease-e2e", version: "1.0.0" });
    const errors = [];
    client.onerror = (error) => errors.push(error.message);
    await client.connect(transport);
    return { client, transport, errors, get stderr() { return stderr; }, pid: transport.pid };
  };
  const runStarts = async () => byAction(await temp.store.listAuditEvents({ limit: 10000 }), WORKFLOW_ACTIONS.runStart);
  const runEnds = async () => byAction(await temp.store.listAuditEvents({ limit: 10000 }), WORKFLOW_ACTIONS.runEnd);

  const a = await connect();
  t.after(() => a.client.close().catch(() => {}));
  const [aStart] = await waitFor(async () => (await runStarts()).length === 1 && runStarts(), "A run start");
  const b = await connect();
  t.after(() => { try { process.kill(b.pid, "SIGKILL"); } catch { /* gone */ } });
  const bStart = (await waitFor(async () => (await runStarts()).length === 2 && runStarts(), "B run start"))[1];
  const s = await connect();
  t.after(() => { try { process.kill(s.pid, "SIGCONT"); process.kill(s.pid, "SIGKILL"); } catch { /* gone */ } });
  const sStart = (await waitFor(async () => (await runStarts()).length === 3 && runStarts(), "S run start"))[2];

  // One read transaction returns the store clock and all three run lease rows.
  const leases = () => temp.store.leaseTransaction(async (h) => ({
    now: h.now, a: await h.lease("run", aStart.runId), b: await h.lease("run", bStart.runId), s: await h.lease("run", sStart.runId),
  }));
  process.kill(b.pid, "SIGKILL"); // crash: no run end
  process.kill(s.pid, "SIGSTOP"); // stall past its lease
  const stopped = await leases();
  const deadline = Math.max(stopped.b.expiresAt, stopped.s.expiresAt);
  assert.ok(stopped.a.expiresAt > stopped.now, "A is live when B and S stop");
  // Wait (bounded) until B's and S's leases are past expiry on the store clock while A keeps renewing.
  const aExpiries = new Set([stopped.a.expiresAt]);
  const observed = await waitFor(async () => {
    const current = await leases();
    aExpiries.add(current.a.expiresAt);
    return current.now > deadline && current.a.expiresAt > current.now && current;
  }, "B and S leases expire while A renews", 400);
  assert.deepEqual([observed.b.expiresAt, observed.b.state], [stopped.b.expiresAt, "held"], "a SIGKILLed connection never renews");
  assert.deepEqual([observed.s.expiresAt, observed.s.state], [stopped.s.expiresAt, "held"], "a SIGSTOPped connection never renews");
  assert.equal(observed.a.state, "held");
  assert.ok(observed.a.expiresAt > deadline, "A renewed past the point where B and S expired");
  assert.ok(aExpiries.size >= 2, `A's heartbeat renewed while B and S were stopped (${aExpiries.size - 1} renewals observed)`);
  const listed = await a.client.callTool({ name: "list_patients", arguments: {} });
  assert.match(JSON.stringify(listed.content), /Synthetic Cat/, "A's heartbeats kept its run live");
  assert.equal((await runEnds()).length, 0, "no MCP run is closed without a recovery entry");

  // Normal operator entry: an MCP restart recovers expired runs as the system recovery principal.
  const c = await connect();
  t.after(() => c.client.close().catch(() => {}));
  const ends = await waitFor(async () => (await runEnds()).length >= 2 && runEnds(), "recovered ends");
  assert.deepEqual(ends.map((e) => e.runId).sort(), [bStart.runId, sStart.runId].sort(), "only expired runs are recovered");
  for (const end of ends) {
    assert.deepEqual([end.outcome, end.metadata.reason], ["failure", "lease_expired"]);
    assert.deepEqual(end.actor, recoveryActor);
  }

  // The stalled process resumes: it is fenced, stops serving and writes nothing more under its run.
  process.kill(s.pid, "SIGCONT");
  const after = await s.client.callTool({ name: "list_patients", arguments: {} }).catch((error) => ({ isError: true, thrown: error.message }));
  assert.doesNotMatch(JSON.stringify(after), /Synthetic Cat/, "a fenced connection never returns clinic data");
  await waitFor(() => { try { process.kill(s.pid, 0); return false; } catch { return true; } }, "fenced MCP process exits");
  const sEvents = (await temp.store.listAuditEvents({ limit: 10000 })).filter((e) => e.runId === sStart.runId);
  assert.equal(sEvents.at(-1).action, WORKFLOW_ACTIONS.runEnd, "nothing follows the recovered end");
  assert.equal(byAction(sEvents, WORKFLOW_ACTIONS.runEnd).length, 1);

  await a.client.close();
  const aEnd = await waitFor(async () => (await runEnds()).find((e) => e.runId === aStart.runId), "A normal end");
  assert.equal(aEnd.outcome, "success");
  assert.equal((await runEnds()).filter((e) => e.runId === aStart.runId).length, 1);
  assert.deepEqual(a.errors, [], "stdout carried only MCP protocol frames");
  assert.doesNotMatch(a.stderr + c.stderr, /Synthetic Cat|555-0100/);
});
