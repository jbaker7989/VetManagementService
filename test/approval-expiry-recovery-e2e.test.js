// #232 end-to-end: the real server.js process, a stub model provider on 127.0.0.1 (no network or paid model call) and
// a durable SQLite clinic authority. The agent proposes a new patient through /api/chat; while the proposal waits,
// a fixture trigger makes the database reject every workflow terminal append. The server's own expiry fails to record
// its terminal, keeps the decision as a pending retry, and the process is killed (SIGKILL). After the fault is removed
// and the server restarts, recovery does not cancel the proposal and the sweep records exactly one expired terminal.
// The approval stays ineligible and no clinical record changes. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { devServerEnv } from "./helpers/serverEnv.js";
import { startStubProvider, stubModelsJson } from "./helpers/stubProvider.js";
import { passingClinicalReport } from "./helpers/clinicalReportFixture.js";
import { sqliteTerminalFault } from "./helpers/auditFault.js";
import { AUTHORITY_FILE } from "../lib/store.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$|DATABASE_URL$|SHUTDOWN_|PI_|OPENAI_|OPENROUTER_|ALLOWED_)/.test(key)));
const readNdjson = (text) => text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

// Polls until check() returns a truthy value (each poll is a real observation, not a timing assumption).
async function until(check, describe, { tries = 400, every = 50 } = {}) {
  for (let i = 0; i < tries; i++) {
    const value = await check();
    if (value) return value;
    await pause(every);
  }
  throw new Error(`timed out waiting for ${describe()}`);
}

function startServer(env, directory) {
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], { cwd: directory, stdio: ["ignore", "pipe", "pipe"], env });
  const server = { child, output: "", exited: once(child, "exit") };
  child.stdout.on("data", (chunk) => { server.output += chunk; });
  child.stderr.on("data", (chunk) => { server.output += chunk; });
  return server;
}

test("e2e (SQLite): an expiry interrupted by an audit failure and a killed server is recorded once after restart", { timeout: 120_000 }, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-232-e2e-"));
  const memory = path.join(directory, "memory");
  const piDir = path.join(directory, "pi");
  await mkdir(memory);
  await mkdir(piDir);
  const model = await startStubProvider({ name: "model", mode: { type: "text", text: "Ready." } });
  await writeFile(path.join(piDir, "models.json"), JSON.stringify(stubModelsJson({ primary: model, failover: model })));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const env = devServerEnv({ ...cleanEnv(), VET_DATA_DIR: memory, HOST: "127.0.0.1", PORT: String(port), ALLOWED_ORIGINS: url, SHUTDOWN_TIMEOUT_MS: "5000",
    PI_CODING_AGENT_DIR: piDir, VET_AGENT_MODELS: "openai/stub-failover", VET_AGENT_STALL_TIMEOUT_MS: "5000",
    APPROVAL_TIMEOUT_MS: "3000", VET_RECOVERY_INTERVAL_MS: "200" });
  const reportFile = path.join(directory, "clinical-report.json");
  await writeFile(reportFile, JSON.stringify(await passingClinicalReport({ provider: "openai", id: "stub-failover" }), null, 2));
  const recorded = spawnSync(process.execPath, [path.join(ROOT, "scripts/eval-record.js"), "--suite", "clinical", reportFile], { cwd: ROOT, env, encoding: "utf8" });
  assert.equal(recorded.status, 0, `${recorded.stdout}\n${recorded.stderr}`);

  const servers = [];
  t.after(async () => {
    for (const server of servers) if (server.child.exitCode === null && server.child.signalCode === null) { server.child.kill("SIGTERM"); await server.exited; }
    await model.close();
    await rm(directory, { recursive: true, force: true });
  });
  const headers = { Origin: url, "X-Requested-With": "vet-agent", "Content-Type": "application/json" };
  const call = async (route, { method = "GET", body } = {}) => {
    const response = await fetch(`${url}${route}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, text: await response.text() };
  };
  const boot = async () => {
    const server = startServer(env, directory);
    servers.push(server);
    await until(async () => (await fetch(`${url}/health`).catch(() => null))?.status === 200 || server.child.exitCode !== null,
      () => `server ready\n${server.output.slice(-3000)}`);
    assert.equal(server.child.exitCode, null, server.output.slice(-3000));
    return server;
  };
  const authorityFile = path.join(memory, AUTHORITY_FILE);
  const query = (sql, ...params) => { const db = new DatabaseSync(authorityFile, { readOnly: true }); try { return db.prepare(sql).all(...params); } finally { db.close(); } };
  const eventsFor = (id) => query("SELECT action, event FROM audit_events WHERE request_id = ? ORDER BY sequence", id)
    .map((row) => ({ action: row.action, ...JSON.parse(row.event) }));
  const pendingRow = (id) => query("SELECT data FROM pending_approvals WHERE id = ?", id).map((row) => JSON.parse(row.data))[0] ?? null;

  // 1. The normal app workflow: a chat turn whose model proposes a new patient.
  let server = await boot();
  const { sessionId } = JSON.parse((await call("/api/session", { method: "POST", body: {} })).text);
  const patientsBefore = JSON.parse((await call("/api/patients")).text);
  model.set({ type: "tool", name: "upsert_patient", arguments: { name: "Synthetic Juniper", species: "cat", owner: { name: "Example Owner", phone: "555-0100" } } });
  const turn = call("/api/chat", { method: "POST", body: { sessionId, message: "Register Synthetic Juniper, a cat" } });
  const pending = await until(async () => JSON.parse((await call(`/api/actions?sessionId=${sessionId}`)).text)[0],
    () => `a pending proposal\n${server.output.slice(-2000)}`);
  const id = pending.id;
  const proposal = await until(() => eventsFor(id).find((event) => event.action === "workflow.proposal"), () => "the durable proposal event");

  // 2. Interrupt: the database now rejects every terminal append, and the server's expiry runs into it.
  const fault = sqliteTerminalFault(authorityFile);
  await fault.install();
  t.after(() => fault.remove());
  await until(() => /approval: (expiry pending retry|terminal expired not recorded) \(audit_unavailable\)/.test(server.output), () => `a failed expiry\n${server.output.slice(-2000)}`);
  const answered = readNdjson((await turn).text);
  assert.equal(answered.at(-1).type, "done", "the agent turn is answered, not left hanging");
  const claim = pendingRow(id)?.expiryClaim;
  assert.ok(claim, "the expiry decision is durable");
  assert.match(server.output, /approval: expiry pending retry \(audit_unavailable\)/, "operators see the pending retry");
  assert.ok(claim.failures >= 1);
  assert.equal(claim.lastFailure, "audit_unavailable");
  assert.deepEqual(eventsFor(id).filter((event) => event.action === "workflow.proposal_terminal"), [], "no terminal was recorded");
  assert.deepEqual(JSON.parse((await call(`/api/actions?sessionId=${sessionId}`)).text), [], "nothing is offered for review");
  assert.equal((await call(`/api/actions/${id}/approve`, { method: "POST", body: { sessionId } })).status, 404, "the expired proposal is ineligible");
  const diagnostics = server.output.split("\n").filter((line) => /approval:|workflow audit:/.test(line)).join("\n");
  assert.doesNotMatch(diagnostics, /injected terminal fault|SQLITE|Synthetic Juniper|555-0100/, "no driver text or patient data in expiry diagnostics");

  // 3. The process is stopped abruptly while the expiry is still pending.
  server.child.kill("SIGKILL");
  await server.exited;
  await fault.remove();

  // 4. Restart: recovery leaves the pending expiry alone, and the sweep records one expired terminal.
  server = await boot();
  await until(() => pendingRow(id) === null, () => `the expiry to finalize\n${server.output.slice(-2000)}`);
  const terminals = eventsFor(id).filter((event) => event.action === "workflow.proposal_terminal");
  assert.deepEqual(terminals.map((event) => [event.metadata.terminal, event.metadata.reason, event.causationId]), [["expired", "timeout", proposal.eventId]],
    "exactly one expired terminal, linked to the original proposal, and no recovery cancellation");
  await pause(600); // three more sweep intervals: the terminal stays unique
  assert.equal(eventsFor(id).filter((event) => event.action === "workflow.proposal_terminal").length, 1);
  assert.equal((await call(`/api/actions/${id}/approve`, { method: "POST", body: { sessionId } })).status, 404, "still ineligible after restart");
  assert.deepEqual(JSON.parse((await call("/api/patients")).text), patientsBefore, "no clinical record changed");
  assert.equal(query("SELECT count(*) AS n FROM audit_events WHERE action IN ('patient.create', 'patient.update')")[0].n, 0);
});
