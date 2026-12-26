// #214 HA-10 end-to-end: the real server.js process with VET_AGENT_MODELS set and two stub provider servers on
// 127.0.0.1 (pi's openrouter and openai providers pointed at them; no network or paid model call). The failover model's
// clinical report is recorded through the trusted `npm run eval:record` CLI. Kill the first provider and chat still
// answers; kill both and chat shows the unavailable message while an approval still saves. Synthetic data only.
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
import { PROVIDER_UNAVAILABLE_MESSAGE } from "../lib/agents/providerPool.js";
import { AUTHORITY_FILE } from "../lib/store.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$|DATABASE_URL$|SHUTDOWN_|PI_|OPENAI_|OPENROUTER_|ALLOWED_)/.test(key)));

async function freePort() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}
const readNdjson = (text) => text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));

test("HA-10 e2e: kill the first provider and chat still answers; kill both and chat is unavailable while approvals save", { timeout: 120_000 }, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-214-e2e-"));
  const memory = path.join(directory, "memory");
  const piDir = path.join(directory, "pi");
  await mkdir(memory);
  await mkdir(piDir);
  const primary = await startStubProvider({ name: "primary", mode: { type: "text", text: "Primary answer." } });
  const failover = await startStubProvider({ name: "failover", mode: { type: "text", text: "Failover answer." } });
  t.after(async () => { await primary.close(); await failover.close(); });
  await writeFile(path.join(piDir, "models.json"), JSON.stringify(stubModelsJson({ primary, failover })));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const env = devServerEnv({ ...cleanEnv(), VET_DATA_DIR: memory, HOST: "127.0.0.1", PORT: String(port), ALLOWED_ORIGINS: url, SHUTDOWN_TIMEOUT_MS: "5000",
    PI_CODING_AGENT_DIR: piDir, VET_AGENT_MODELS: "openrouter/stub/primary,openai/stub-failover", VET_AGENT_STALL_TIMEOUT_MS: "2000" });

  // The trusted CLI records the OpenAI model's clinical report into this clinic's store (never over HTTP).
  const reportFile = path.join(directory, "clinical-report.json");
  await writeFile(reportFile, JSON.stringify(await passingClinicalReport({ provider: "openai", id: "stub-failover" }), null, 2));
  const recorded = spawnSync(process.execPath, [path.join(ROOT, "scripts/eval-record.js"), "--suite", "clinical", reportFile], { cwd: ROOT, env, encoding: "utf8" });
  assert.equal(recorded.status, 0, `${recorded.stdout}\n${recorded.stderr}`);
  assert.match(recorded.stdout, /Recorded clinical report .* for openai\/stub-failover/);
  const refused = spawnSync(process.execPath, [path.join(ROOT, "scripts/eval-record.js"), "--suite", "clinical", path.join(directory, "missing.json")], { cwd: ROOT, env, encoding: "utf8" });
  assert.notEqual(refused.status, 0, "a missing or invalid report is refused");

  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], { cwd: directory, stdio: ["ignore", "pipe", "pipe"], env });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const exited = once(child, "exit");
  t.after(async () => { if (child.exitCode === null) { child.kill("SIGTERM"); await exited; } await rm(directory, { recursive: true, force: true }); });
  for (let i = 0; ; i++) {
    const response = await fetch(`${url}/health`).catch(() => null);
    if (response?.status === 200) break;
    if (i > 400 || child.exitCode !== null) throw new Error(`server not ready\n${output.slice(-3000)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const headers = { Origin: url, "X-Requested-With": "vet-agent", "Content-Type": "application/json" };
  const call = async (route, { method = "GET", body } = {}) => {
    const response = await fetch(`${url}${route}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, text: await response.text() };
  };
  const { sessionId } = JSON.parse((await call("/api/session", { method: "POST", body: {} })).text);
  const chat = async (message) => readNdjson((await call("/api/chat", { method: "POST", body: { sessionId, message } })).text);
  const textOf = (events) => events.filter((e) => e.type === "text").map((e) => e.delta).join("");

  const first = await chat("Hello");
  assert.equal(textOf(first), "Primary answer.", JSON.stringify(first));
  assert.equal(first.at(-1).type, "done");

  await primary.close(); // the first provider is gone: connection refused
  const second = await chat("Still there?");
  assert.equal(textOf(second), "Failover answer.", `${JSON.stringify(second)}\n${output.slice(-2000)}`);
  assert.equal(second.at(-1).type, "done");
  assert.match(output, /agent provider failover: agent=clinic provider=openrouter toProvider=openai reason=connection/);

  // A proposal made while one provider still served is approved while every provider is down.
  failover.set({ type: "tool", name: "upsert_patient", arguments: { name: "Milo", species: "dog", owner: { name: "Robin Example", phone: "555-0123" } } });
  const proposing = call("/api/chat", { method: "POST", body: { sessionId, message: "Register Milo, a dog, owner Robin Example 555-0123" } });
  let pending;
  for (let i = 0; i < 200 && !pending; i++) {
    pending = JSON.parse((await call(`/api/actions?sessionId=${sessionId}`)).text)[0];
    if (!pending) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(pending, `a pending proposal\n${output.slice(-2000)}`);
  await failover.close(); // now both are down
  const approved = await call(`/api/actions/${pending.id}/approve`, { method: "POST", body: { sessionId } });
  assert.equal(approved.status, 200, approved.text);
  assert.equal(JSON.parse(approved.text).status, "approved");
  const proposal = readNdjson((await proposing).text);
  assert.equal(proposal.at(-1).type, "error", "the turn could not finish after the approval, and was not retried elsewhere");
  const patients = JSON.parse((await call("/api/patients")).text);
  assert.ok(patients.some((p) => p.name === "Milo"), "the approval saved while every provider was down");

  const down = await chat("Anyone?");
  assert.deepEqual(down.filter((e) => e.type === "error").map((e) => e.message), [PROVIDER_UNAVAILABLE_MESSAGE], JSON.stringify(down));
  assert.equal((await fetch(`${url}/health`)).status, 200, "readiness does not depend on a model provider");
  assert.match(output, /agent providers: all providers down \(agent=clinic reason=connection\)/);
  const providerLines = output.split("\n").filter((line) => /agent provider/.test(line));
  assert.ok(providerLines.length >= 2);
  assert.doesNotMatch(providerLines.join("\n"), /Milo|Robin|555-0123|stub status|ECONNREFUSED/, "no patient data or provider text in the failover or all-down logs");

  const db = new DatabaseSync(path.join(memory, AUTHORITY_FILE), { readOnly: true });
  try {
    const alerts = db.prepare("SELECT alert, severity FROM alerts").all();
    assert.deepEqual(alerts.map((a) => [a.alert, a.severity]), [["agent_providers_down", "critical"]], `one alert outbox row per all-down episode: ${JSON.stringify(alerts)}\n${output.split("\n").filter((l) => /agent provider|alert/.test(l)).join("\n")}`);
    const ends = db.prepare("SELECT event FROM audit_events WHERE action = 'workflow.run_end' ORDER BY sequence").all().map((row) => JSON.parse(row.event).metadata);
    assert.deepEqual(ends.slice(0, 2).map((m) => [m.provider, m.model]), [["openrouter", "stub/primary"], ["openai", "stub-failover"]], JSON.stringify(ends));
    assert.equal(ends.at(-1).reason, "provider_unavailable");
    assert.equal(ends.at(-1).provider, undefined, "nothing served the all-down turn");
  } finally { db.close(); }
});
