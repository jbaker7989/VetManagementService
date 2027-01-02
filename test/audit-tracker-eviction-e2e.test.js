// #249 END-TO-END: the real `node server.js` service (stdout and stderr captured) with metrics enabled, a short
// anomaly window (VET_AUDIT_WINDOW_MS) and a small tracker cap (VET_AUDIT_TRACKER_MAX_KEYS). A stub OpenAI-compatible
// provider on 127.0.0.1 issues the find_patient tool calls a model would (no network or paid model call). Synthetic
// chat sessions turn over; the operator's metrics scrape shows the tracker bounded by the cap and then emptied once the
// windows expire. A heavy session's bulk_reads alert line still appears in the service output, with no record value,
// and no session id reaches the exposition. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { devServerEnv } from "./helpers/serverEnv.js";
import { startStubProvider, stubModelsJson } from "./helpers/stubProvider.js";
import { passingClinicalReport } from "./helpers/clinicalReportFixture.js";
import { FIND_BY_NAME, SEED_PATIENT, leakedValues } from "./helpers/operationalLogFixture.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const METRICS_TOKEN = "trackerScrapeSynthetic_0123456789abcdef";
const WINDOW_MS = 4000;
const MAX_KEYS = 8;
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$|DATABASE_URL$|SHUTDOWN_|PI_|OPENAI_|OPENROUTER_|ALLOWED_)/.test(key)));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const readNdjson = (text) => text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
const jsonLines = (output) => output.split("\n").filter((line) => line.startsWith("{")).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
const sample = (text, line) => { const m = new RegExp(`^${line.replace(/[{}()[\]|.+*?^$\\]/g, "\\$&")} (\\S+)$`, "m").exec(text); return m ? Number(m[1]) : undefined; };
const find = { type: "tool", name: "find_patient", arguments: FIND_BY_NAME, after: null };
async function freePort() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function launchTrackerServer(t, { cap, windowMs, overrides = {} }) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-249-e2e-"));
  const memory = path.join(directory, "memory");
  const piDir = path.join(directory, "pi");
  await mkdir(memory);
  await mkdir(piDir);
  const model = await startStubProvider({ name: "model", mode: { type: "text", text: "Done." } });
  await writeFile(path.join(piDir, "models.json"), JSON.stringify(stubModelsJson({ primary: model, failover: model })));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const env = devServerEnv({ ...cleanEnv(), VET_DATA_DIR: memory, HOST: "127.0.0.1", PORT: String(port), ALLOWED_ORIGINS: url, SHUTDOWN_TIMEOUT_MS: "5000",
    PI_CODING_AGENT_DIR: piDir, VET_AGENT_MODELS: "openai/stub-failover", VET_AGENT_STALL_TIMEOUT_MS: "5000",
    VET_METRICS_ENABLED: "true",
    VET_API_CLIENTS: JSON.stringify([{ id: "scraper", sha256: createHash("sha256").update(METRICS_TOKEN).digest("hex"), permissions: ["metrics-read"] }]),
    VET_AUDIT_WINDOW_MS: String(windowMs), VET_AUDIT_TRACKER_MAX_KEYS: String(cap), ...overrides });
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
  const scrape = async () => {
    const response = await fetch(`${url}/api/metrics`, { headers: { Authorization: `Bearer ${METRICS_TOKEN}`, Origin: url } });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    return text;
  };
  const newSession = async () => JSON.parse((await call("/api/session", { method: "POST", body: {} })).text).sessionId;
  async function turn(sessionId, modes) {
    model.set({ type: "text", text: "Done." });
    model.queue.push(...modes, { type: "text", text: "Done." });
    const { status, text } = await call("/api/chat", { method: "POST", body: { sessionId, message: "Find the patient" } });
    assert.equal(status, 200, text);
    const events = readNdjson(text);
    assert.equal(events.at(-1).type, "done", JSON.stringify(events));
    return events;
  }
  return { newSession, turn, scrape, output: () => output };
}

test("#249 e2e AC1/AC2/AC3: a running service keeps the anomaly tracker bounded through session turnover and still alerts", { timeout: 120_000 }, async (t) => {
  const { newSession, turn, scrape, output } = await launchTrackerServer(t, { cap: MAX_KEYS, windowMs: WINDOW_MS });
  // Session turnover: 12 synthetic chat sessions, one real find_patient call each, more than the cap of 8.
  const turnover = [];
  for (let i = 0; i < 12; i++) {
    const sessionId = await newSession();
    turnover.push(sessionId);
    await turn(sessionId, [find]);
  }
  let text = await scrape();
  assert.match(text, /^# TYPE vet_audit_tracker_keys gauge$/m);
  assert.match(text, /^# TYPE vet_audit_tracker_evictions_total counter$/m);
  assert.ok(sample(text, "vet_audit_tracker_keys") <= MAX_KEYS, `the tracker is bounded by the cap\n${text}`);
  const evicted = (body) => (sample(body, 'vet_audit_tracker_evictions_total{reason="capacity"}') ?? 0) + (sample(body, 'vet_audit_tracker_evictions_total{reason="expired"}') ?? 0);
  assert.ok(evicted(text) >= 12 - MAX_KEYS, `the turned-over windows were evicted\n${text}`);

  // After the window passes with no calls, each scrape's bounded sweep empties the tracker.
  const deadline = Date.now() + WINDOW_MS * 4;
  while ((sample(text, "vet_audit_tracker_keys") ?? -1) !== 0 && Date.now() < deadline) {
    await pause(250);
    text = await scrape();
  }
  assert.equal(sample(text, "vet_audit_tracker_keys"), 0, `expired windows are evicted after a quiet period\n${text}`);
  assert.ok(sample(text, 'vet_audit_tracker_evictions_total{reason="expired"}') >= 1);

  // A heavy session: 21 reads in one turn cross the bulk-read threshold (20); its alert line appears once.
  const heavy = await newSession();
  await turn(heavy, Array.from({ length: 21 }, () => find));
  for (let i = 0; i < 100 && !jsonLines(output()).some((entry) => entry.event === "bulk_reads"); i++) await pause(20);
  const alerts = jsonLines(output()).filter((entry) => entry.level === "alert" && entry.event === "bulk_reads");
  assert.deepEqual(alerts.map(({ sessionId, threshold, windowMs, source }) => ({ sessionId, threshold, windowMs, source })),
    [{ sessionId: heavy, threshold: 20, windowMs: WINDOW_MS, source: "chat" }]);
  text = await scrape();
  assert.ok(sample(text, "vet_audit_tracker_keys") >= 1 && sample(text, "vet_audit_tracker_keys") <= MAX_KEYS);
  assert.equal(jsonLines(output()).filter((entry) => entry.event === "tool_call" && entry.tool === "find_patient").length, 12 + 21);

  // No record value in any service output line, and no session id or token in the exposition.
  assert.deepEqual(leakedValues(output()), [], `service output leaked values:\n${output().slice(-3000)}`);
  for (const sessionId of [...turnover, heavy]) assert.ok(!text.includes(sessionId), "the exposition carries no session id");
  assert.doesNotMatch(output(), /trackerScrapeSynthetic/);
});

test("#299 e2e AC1/AC3: minimum cap preserves both alerts and the aggregate gauge", { timeout: 45_000 }, async (t) => {
  const { newSession, turn, scrape, output } = await launchTrackerServer(t, {
    cap: 1, windowMs: 60_000, overrides: { APPROVAL_TIMEOUT_MS: "1000" },
  });
  const sessionId = await newSession();
  const { name, species } = SEED_PATIENT;
  const propose = { type: "tool", name: "upsert_patient", arguments: { name, species }, after: null };
  const turns = [await turn(sessionId, Array(6).fill([find, propose]).flat()), await turn(sessionId, Array(15).fill(find))];
  assert.deepEqual(turns.map((events) => events.filter(({ type }) => type === "tool_end").length), [12, 15]);
  const text = await scrape();
  const lines = jsonLines(output());
  const alerts = lines.filter(({ event }) => ["bulk_reads", "repeated_mutation_proposals"].includes(event));
  assert.deepEqual(alerts.map(({ event, sessionId: id, level }) => [event, id, level]),
    [["repeated_mutation_proposals", sessionId, "alert"], ["bulk_reads", sessionId, "alert"]]);
  assert.match(text, /^# TYPE vet_audit_tracker_keys gauge$/m);
  assert.equal(sample(text, "vet_audit_tracker_keys"), 2);
  assert.equal(sample(text, 'vet_audit_tracker_evictions_total{reason="capacity"}'), 0);
  assert.ok(!text.includes(sessionId));
  assert.deepEqual(leakedValues(output()), []);
});
