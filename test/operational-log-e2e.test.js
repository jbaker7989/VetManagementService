// #245 END-TO-END: the production-shaped service entry points with their default operational sinks.
//  - The real `node server.js` process (stdout and stderr captured) with a stub OpenAI-compatible provider on 127.0.0.1
//    that issues the tool calls a model would (no network or paid model call): a chat turn that creates a patient, a
//    chat turn that finds it by name and edits it, and a free-text intake turn that proposes a visit. Staff approve
//    over HTTP.
//  - The real MCP stdio server (stderr captured) driven by the real SDK client: find_patient by name, an upsert that
//    fails (no web approval API is configured) and bulk_intake with a synthetic filename and rows.
// Every captured byte is searched for the synthetic record values; the expected tool_call events and the durable
// workflow audit are asserted. Synthetic data only.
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
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { devServerEnv } from "./helpers/serverEnv.js";
import { startStubProvider, stubModelsJson } from "./helpers/stubProvider.js";
import { passingClinicalReport } from "./helpers/clinicalReportFixture.js";
import { AUTHORITY_FILE } from "../lib/store.js";
import { FIND_BY_NAME, INTAKE_TEXT, PATIENT_EDIT, SEED_PATIENT, VISIT_EDIT, leakedValues } from "./helpers/operationalLogFixture.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$|DATABASE_URL$|SHUTDOWN_|PI_|OPENAI_|OPENROUTER_|ALLOWED_)/.test(key)));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const readNdjson = (text) => text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
const toolLines = (output) => output.split("\n").filter((line) => line.startsWith("{") && line.includes("\"tool_call\"")).map((line) => JSON.parse(line));
async function freePort() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}
const toolMode = (name, args) => ({ type: "tool", name, arguments: args, after: null });
// #193: the model never sends owner contact or staff names; staff enter them on the local proposal card.
const { id: _seedId, owner: SEED_OWNER, ...SEED_CREATE } = SEED_PATIENT;
const { owner: EDIT_OWNER, ...PATIENT_EDIT_MODEL } = PATIENT_EDIT;
const VISIT_EDIT_MODEL = { ...VISIT_EDIT, treatmentLog: VISIT_EDIT.treatmentLog.map(({ note }) => ({ note })) };
const localFieldsFor = (action) => action.tool === "upsert_visit"
  ? { performedBy: VISIT_EDIT.treatmentLog.map((entry) => entry.performedBy) }
  : { owner: action.localEntry?.existing ? EDIT_OWNER : SEED_OWNER };

test("#245 e2e AC1/AC2: chat, intake and MCP service output contains tool identities and no synthetic record value", { timeout: 120_000 }, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-245-e2e-"));
  const memory = path.join(directory, "memory");
  const piDir = path.join(directory, "pi");
  await mkdir(memory);
  await mkdir(piDir);
  const model = await startStubProvider({ name: "model", mode: { type: "text", text: "Done." } });
  await writeFile(path.join(piDir, "models.json"), JSON.stringify(stubModelsJson({ primary: model, failover: model })));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const env = devServerEnv({ ...cleanEnv(), VET_DATA_DIR: memory, HOST: "127.0.0.1", PORT: String(port), ALLOWED_ORIGINS: url, SHUTDOWN_TIMEOUT_MS: "5000",
    PI_CODING_AGENT_DIR: piDir, VET_AGENT_MODELS: "openai/stub-failover", VET_AGENT_STALL_TIMEOUT_MS: "5000" });
  const reportFile = path.join(directory, "clinical-report.json");
  await writeFile(reportFile, JSON.stringify(await passingClinicalReport({ provider: "openai", id: "stub-failover" }), null, 2));
  const recorded = spawnSync(process.execPath, [path.join(ROOT, "scripts/eval-record.js"), "--suite", "clinical", reportFile], { cwd: ROOT, env, encoding: "utf8" });
  assert.equal(recorded.status, 0, `${recorded.stdout}\n${recorded.stderr}`);

  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], { cwd: directory, stdio: ["ignore", "pipe", "pipe"], env });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) { child.kill("SIGTERM"); await exited; }
    await model.close();
    await rm(directory, { recursive: true, force: true });
  });
  for (let i = 0; ; i++) {
    if ((await fetch(`${url}/health`).catch(() => null))?.status === 200) break;
    if (i > 400 || child.exitCode !== null) throw new Error(`server not ready\n${output.slice(-3000)}`);
    await pause(50);
  }
  const headers = { Origin: url, "X-Requested-With": "vet-agent", "Content-Type": "application/json" };
  const call = async (route, { method = "GET", body } = {}) => {
    const response = await fetch(`${url}${route}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, text: await response.text() };
  };
  const { sessionId } = JSON.parse((await call("/api/session", { method: "POST", body: {} })).text);
  // One turn through the normal route: the stub answers each model request from `modes`, staff approve every proposal.
  async function turn(route, body, modes) {
    model.set({ type: "text", text: "Done." });
    model.queue.push(...modes, { type: "text", text: "Done." });
    let settled = false;
    const answer = call(route, { method: "POST", body: { sessionId, ...body } }).finally(() => { settled = true; });
    while (!settled) {
      for (const action of JSON.parse((await call(`/api/actions?sessionId=${sessionId}`)).text)) {
        const approved = await call(`/api/actions/${action.id}/approve`, { method: "POST", body: { sessionId, localFields: localFieldsFor(action) } });
        assert.equal(approved.status, 200, approved.text);
      }
      await pause(20);
    }
    const { status, text } = await answer;
    assert.equal(status, 200, text);
    const events = readNdjson(text);
    assert.equal(events.at(-1).type, "done", JSON.stringify(events));
    return events;
  }

  await turn("/api/chat", { message: "Register a new patient" }, [toolMode("upsert_patient", SEED_CREATE)]);
  const created = JSON.parse((await call("/api/patients")).text).find((patient) => patient.name === SEED_PATIENT.name);
  assert.ok(created, "the created patient was approved and saved");
  const edit = { ...PATIENT_EDIT, id: created.id };
  const modelEdit = { ...PATIENT_EDIT_MODEL, id: created.id };
  await turn("/api/chat", { message: "Find the patient and update the record" },
    [toolMode("find_patient", FIND_BY_NAME), toolMode("upsert_patient", modelEdit)]);
  const intake = await turn("/api/upload", { filename: "note.txt", content: INTAKE_TEXT }, [toolMode("upsert_visit", { ...VISIT_EDIT_MODEL, patientId: created.id })]);
  assert.ok(intake.some((event) => event.type === "tool_end" && event.toolName === "upsert_visit" && event.isError === false), JSON.stringify(intake));
  const patients = JSON.parse((await call("/api/patients")).text);
  assert.ok(patients.some((patient) => patient.id === created.id && patient.name === PATIENT_EDIT.name), "the edit was approved and saved");

  child.kill("SIGTERM");
  await exited;

  // The MCP stdio server over the same authority, with its default stderr sink.
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, "agent-home/mcp/server.js")], cwd: ROOT, stderr: "pipe",
    env: { ...cleanEnv(), VET_MODE: "development", VET_CLINIC_ID: "north", VET_DATA_DIR: memory, VET_MCP_INTEGRATION_ID: "mcp-245" } });
  let mcpErr = "";
  transport.stderr.on("data", (chunk) => { mcpErr += chunk; });
  const client = new Client({ name: "operational-log-e2e", version: "1.0.0" });
  await client.connect(transport);
  t.after(() => client.close().catch(() => {}));
  const found = await client.callTool({ name: "find_patient", arguments: FIND_BY_NAME });
  assert.equal(found.isError, undefined, JSON.stringify(found));
  const failed = await client.callTool({ name: "upsert_patient", arguments: edit });
  assert.equal(failed.isError, true, "without a web approval API the MCP upsert fails closed");
  const csv = `name,species,breed,owner.name,owner.phone\n${SEED_PATIENT.name} Two,dog,${SEED_PATIENT.breed},${SEED_PATIENT.owner.name},555-0145\n`;
  const bulk = await client.callTool({ name: "bulk_intake", arguments: { filename: "pickle-testcase-ann-synthetic.csv", content: csv } });
  assert.equal(bulk.isError, undefined, JSON.stringify(bulk));
  await client.close();
  for (let i = 0; i < 100 && toolLines(mcpErr).length < 3; i++) await pause(20);

  // AC1: no synthetic value anywhere in captured service output (operational lines, error lines, startup lines).
  assert.deepEqual(leakedValues(output), [], `web service output leaked values:\n${output.slice(-3000)}`);
  assert.deepEqual(leakedValues(mcpErr), [], `MCP stderr leaked values:\n${mcpErr.slice(-3000)}`);
  assert.equal(/pickle|ann-synthetic/i.test(mcpErr), false, "the bulk_intake filename is withheld");

  // AC2: the expected operational events, with identity and reviewed field names.
  const web = toolLines(output);
  assert.deepEqual(web.map(({ tool, source, fields }) => ({ tool, source, fields })), [
    { tool: "upsert_patient", source: "chat", fields: Object.keys(SEED_CREATE).sort() },
    { tool: "find_patient", source: "chat", fields: ["name", "ownerName"] },
    { tool: "upsert_patient", source: "chat", fields: Object.keys(modelEdit).sort() },
    { tool: "upsert_visit", source: "intake", fields: Object.keys(VISIT_EDIT_MODEL).sort() },
  ]);
  const mcp = toolLines(mcpErr);
  assert.deepEqual(mcp.map(({ tool, source, fields }) => ({ tool, source, fields })), [
    { tool: "find_patient", source: "mcp", fields: ["name", "ownerName"] },
    { tool: "upsert_patient", source: "mcp", fields: Object.keys(edit).sort() },
    { tool: "bulk_intake", source: "mcp", fields: ["content", "filename"] },
  ]);
  for (const line of [...web, ...mcp]) assert.equal(line.unreviewedFieldCount, 0);
  assert.equal(mcp[0].actor.id, "mcp-245");

  // AC2: the durable workflow audit, read from the authority, records the same tools in order.
  const db = new DatabaseSync(path.join(memory, AUTHORITY_FILE), { readOnly: true });
  let starts;
  try {
    starts = db.prepare("SELECT event FROM audit_events WHERE action = 'workflow.tool_start' ORDER BY sequence").all()
      .map((row) => JSON.parse(row.event).metadata.tool);
  } finally { db.close(); }
  assert.deepEqual(starts, [...web, ...mcp].map((line) => line.tool), JSON.stringify(intake));
});
