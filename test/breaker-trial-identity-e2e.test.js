// #231 end-to-end: the real server.js process with two local stub providers on 127.0.0.1 (pi's openrouter and openai
// providers pointed at them; no network or paid model call). Overlapping clinic chat requests over HTTP: one primary
// request is held while five others fail and open the primary's circuit; after the 15 s backoff the half-open trial is
// held too. The old request's late answer reaches its own caller but cannot admit another trial early: staff keep getting
// the failover model until the trial itself succeeds. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { devServerEnv } from "./helpers/serverEnv.js";
import { startStubProvider, stubModelsJson } from "./helpers/stubProvider.js";
import { passingClinicalReport } from "./helpers/clinicalReportFixture.js";
import { BREAKER_DEFAULTS } from "../lib/agents/providerPool.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$|DATABASE_URL$|SHUTDOWN_|PI_|OPENAI_|OPENROUTER_|ALLOWED_)/.test(key)));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const barrier = () => { let open; const until = new Promise((resolve) => { open = resolve; }); return { until, open }; };
const readNdjson = (text) => text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
const textOf = (events) => events.filter((e) => e.type === "text").map((e) => e.delta).join("");

async function freePort() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

test("#231 e2e AC1-AC3: a late primary response cannot admit another trial early; staff keep the failover model until the trial succeeds", { timeout: 120_000 }, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-231-e2e-"));
  const memory = path.join(directory, "memory");
  const piDir = path.join(directory, "pi");
  await mkdir(memory);
  await mkdir(piDir);
  const primary = await startStubProvider({ name: "primary", mode: { type: "text", text: "Primary answer." } });
  const failover = await startStubProvider({ name: "failover", mode: { type: "text", text: "Failover answer." } });
  const old = barrier();
  const trial = barrier();
  t.after(async () => { old.open(); trial.open(); await primary.close(); await failover.close(); });
  await writeFile(path.join(piDir, "models.json"), JSON.stringify(stubModelsJson({ primary, failover })));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  // The held requests must not count as stalls: the stall budget is longer than the test's waits.
  const env = devServerEnv({ ...cleanEnv(), VET_DATA_DIR: memory, HOST: "127.0.0.1", PORT: String(port), ALLOWED_ORIGINS: url, SHUTDOWN_TIMEOUT_MS: "5000",
    PI_CODING_AGENT_DIR: piDir, VET_AGENT_MODELS: "openrouter/stub/primary,openai/stub-failover", VET_AGENT_STALL_TIMEOUT_MS: "90000" });

  const reportFile = path.join(directory, "clinical-report.json");
  await writeFile(reportFile, JSON.stringify(await passingClinicalReport({ provider: "openai", id: "stub-failover" }), null, 2));
  const recorded = spawnSync(process.execPath, [path.join(ROOT, "scripts/eval-record.js"), "--suite", "clinical", reportFile], { cwd: ROOT, env, encoding: "utf8" });
  assert.equal(recorded.status, 0, `${recorded.stdout}\n${recorded.stderr}`);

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
    await sleep(50);
  }
  const headers = { Origin: url, "X-Requested-With": "vet-agent", "Content-Type": "application/json" };
  const call = async (route, { method = "GET", body } = {}) => {
    const response = await fetch(`${url}${route}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, text: await response.text() };
  };
  // One staff session per overlapping request (a session runs one turn at a time).
  const session = async () => JSON.parse((await call("/api/session", { method: "POST", body: {} })).text).sessionId;
  const chat = async (sessionId, message) => readNdjson((await call("/api/chat", { method: "POST", body: { sessionId, message } })).text);
  const primaryState = async () => JSON.parse((await call("/api/agents/status")).text).providers.find((p) => p.provider === "openrouter")?.state;
  const waitForPrimaryRequests = async (count) => {
    for (let i = 0; primary.requests < count; i++) { if (i > 400) throw new Error(`primary saw ${primary.requests} requests\n${output.slice(-2000)}`); await sleep(25); }
  };
  const tail = () => output.split("\n").filter((line) => /agent provider/.test(line)).join("\n");

  // 1. A slow primary request is admitted while the circuit is closed, and held.
  primary.queue.push({ type: "gate", until: old.until, then: { type: "text", text: "Late primary answer." } });
  for (let i = 0; i < BREAKER_DEFAULTS.consecutiveFailures; i++) primary.queue.push({ type: "status", status: 503 });
  const slowSession = await session();
  const slow = chat(slowSession, "Summarise the last visit");
  await waitForPrimaryRequests(1);

  // 2. Five overlapping requests fail on the primary (503) and fail over: the primary's circuit opens.
  const others = [];
  for (let i = 0; i < 4; i++) others.push(await session());
  for (let i = 0; i < BREAKER_DEFAULTS.consecutiveFailures; i++) {
    const events = await chat(others[i % others.length], `Question ${i}`);
    assert.equal(textOf(events), "Failover answer.", `${JSON.stringify(events)}\n${tail()}`);
  }
  assert.equal(primary.requests, 1 + BREAKER_DEFAULTS.consecutiveFailures, "one primary request per failed turn (no retries)");
  assert.equal(await primaryState(), "open");
  assert.equal(textOf(await chat(others[0], "While open")), "Failover answer.");
  assert.equal(primary.requests, 1 + BREAKER_DEFAULTS.consecutiveFailures, "an open primary is skipped");

  // 3. After the backoff the next request is the half-open trial, and it is held.
  await sleep(BREAKER_DEFAULTS.baseBackoffMs + 250);
  primary.queue.push({ type: "gate", until: trial.until, then: { type: "text", text: "Primary trial answer." } });
  const trialSession = await session();
  const trialTurn = chat(trialSession, "Trial question");
  await waitForPrimaryRequests(2 + BREAKER_DEFAULTS.consecutiveFailures);
  assert.equal(await primaryState(), "half-open");
  const trialAttempts = primary.requests;
  assert.equal(textOf(await chat(others[1], "During the trial")), "Failover answer.", "other staff fail over while the trial is pending");

  // 4. The old request's late answer reaches its own caller, and changes nothing else.
  old.open();
  const late = await slow;
  assert.equal(textOf(late), "Late primary answer.", JSON.stringify(late));
  assert.equal(late.at(-1).type, "done");
  assert.equal(await primaryState(), "half-open", "the late response did not close the circuit");
  for (let i = 0; i < 3; i++) {
    const events = await chat(others[(i + 2) % others.length], `After the late answer ${i}`);
    assert.equal(textOf(events), "Failover answer.", `the late response did not let a request reach the primary\n${tail()}`);
  }
  assert.equal(primary.requests, trialAttempts, "no request reached the primary beyond the one trial");

  // 5. The trial's own success resumes service on the primary.
  trial.open();
  const settled = await trialTurn;
  assert.equal(textOf(settled), "Primary trial answer.", JSON.stringify(settled));
  assert.equal(await primaryState(), "closed");
  assert.equal(textOf(await chat(others[0], "Back to normal?")), "Primary answer.");
  assert.doesNotMatch(tail(), /Summarise|Question|stub status/, "provider logs stay value-free");
});
