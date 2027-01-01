// #180 HA-04 end-to-end: two real `node server.js` replicas on ONE throwaway PostgreSQL 16 database, behind the shipped
// deploy/replicas-proxy.conf running in a real nginx container (fixture addresses and an upstream trace are added;
// #260 picks host networking on Linux Docker Engine and host.docker.internal on Docker Desktop), with stub
// model providers on 127.0.0.1 (no network or paid model call; each replica's stub answers with its own name). The
// browser's session header keeps a conversation on one replica. Chat proposes a patient (a pending approval) and the
// owning replica is SIGKILLed mid-turn. The next message goes through the proxy to the survivor, which answers busy
// until the dead turn's lease expires, then rebuilds the conversation and says so. The approval is still listed and is
// approved exactly once; the killed POST is never replayed; one proposal exists. A replacement replica later gets the
// session back and rebuilds it too. Needs VET_PG_TEST_URL, Docker and openssl. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { request } from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { migratePostgres } from "../lib/storage/postgresAuthority.js";
import { devServerEnv } from "./helpers/serverEnv.js";
import { startStubProvider, stubModelsJson } from "./helpers/stubProvider.js";
import { passingClinicalReport } from "./helpers/clinicalReportFixture.js";
import { nginxHostRoutePlan, replicaProxyConf, sessionReplica, startReplicaProxy } from "./helpers/nginxHostRoute.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pgUrl = process.env.VET_PG_TEST_URL;
const has = (command, args) => { try { return spawnSync(command, args, { stdio: "ignore", timeout: 20000 }).status === 0; } catch { return false; } };
const ready = Boolean(pgUrl) && has("docker", ["info"]) && has("openssl", ["version"]);
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$|DATABASE_URL$|SHUTDOWN_|PI_|OPENAI_|OPENROUTER_|ALLOWED_)/.test(key)));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ndjson = (text) => text.trim().split("\n").filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
const textOf = (events) => events.filter((event) => event.type === "text").map((event) => event.delta).join("");

async function freePort() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}
async function until(check, describe, { tries = 300, every = 100 } = {}) {
  for (let i = 0; i < tries; i++) {
    const value = await check();
    if (value) return value;
    await pause(every);
  }
  throw new Error(`timed out waiting for ${describe()}`);
}

if (ready) {
  test("HA-04 e2e (PostgreSQL + nginx): a replica is killed mid-conversation; the next message is answered by another replica with the approval intact", { timeout: 240_000 }, async (t) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "vet-180-e2e-"));
    const cleanups = [];
    t.after(async () => { for (const cleanup of cleanups.reverse()) await cleanup().catch(() => {}); await rm(directory, { recursive: true, force: true }); });

    // A throwaway database, migrated as the deploy step does.
    const name = `vet_ha04_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const admin = new pg.Pool({ connectionString: pgUrl, max: 1 });
    cleanups.push(() => admin.end());
    await admin.query(`CREATE DATABASE ${name}`);
    cleanups.push(() => admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
    const databaseUrl = new URL(pgUrl);
    databaseUrl.pathname = `/${name}`;
    const db = new pg.Pool({ connectionString: databaseUrl.href, max: 2 });
    cleanups.push(() => db.end());
    await db.query("CREATE SCHEMA vetscribe");
    await migratePostgres({ pool: db, schema: "vetscribe", appRole: databaseUrl.username || "postgres" });
    const count = async (action) => Number((await db.query("SELECT count(*) AS n FROM vetscribe.audit_events WHERE action = $1", [action])).rows[0].n);

    // One stub model per process. The initial pair's roles are assigned after nginx routes the session.
    const initial = ["one", "two"];
    const providers = {};
    for (const id of [...initial, "A2"]) {
      providers[id] = await startStubProvider({ name: id, mode: { type: "text", text: `Answer from ${id}.` } });
      cleanups.push(() => providers[id].close());
    }
    const proxyPort = await freePort();
    const origin = `https://localhost:${proxyPort}`;
    const ports = [await freePort(), await freePort()];
    const baseEnv = (id) => devServerEnv({ ...cleanEnv(), VET_STORAGE: "postgres", DATABASE_URL: databaseUrl.href, VET_PG_SSL: "disable", VET_PG_POOL_MAX: "4",
      VET_DATA_DIR: path.join(directory, `memory-${id}`), HOST: "127.0.0.1", ALLOWED_ORIGINS: origin, SHUTDOWN_TIMEOUT_MS: "5000",
      PI_CODING_AGENT_DIR: path.join(directory, `pi-${id}`), VET_AGENT_MODELS: "openai/stub-failover", VET_AGENT_STALL_TIMEOUT_MS: "10000",
      APPROVAL_TIMEOUT_MS: "120000", VET_TURN_LEASE_MS: "2000" });
    for (const id of [...initial, "A2"]) {
      await mkdir(path.join(directory, `memory-${id}`), { recursive: true });
      await mkdir(path.join(directory, `pi-${id}`), { recursive: true });
      await writeFile(path.join(directory, `pi-${id}`, "models.json"), JSON.stringify(stubModelsJson({ primary: providers[id], failover: providers[id] })));
    }
    // The clinical report that lets the stub model serve, recorded once into the shared database by the trusted CLI.
    const reportFile = path.join(directory, "clinical-report.json");
    await writeFile(reportFile, JSON.stringify(await passingClinicalReport({ provider: "openai", id: "stub-failover" }), null, 2));
    const recorded = spawnSync(process.execPath, [path.join(ROOT, "scripts/eval-record.js"), "--suite", "clinical", reportFile], { cwd: ROOT, env: baseEnv(initial[0]), encoding: "utf8" });
    assert.equal(recorded.status, 0, `${recorded.stdout}\n${recorded.stderr}`);

    const replicas = {};
    const boot = async (id, port) => {
      const child = spawn(process.execPath, [path.join(ROOT, "server.js")], { cwd: directory, stdio: ["ignore", "pipe", "pipe"], env: { ...baseEnv(id), PORT: String(port) } });
      const replica = { child, output: "", exited: once(child, "exit") };
      child.stdout.on("data", (chunk) => { replica.output += chunk; });
      child.stderr.on("data", (chunk) => { replica.output += chunk; });
      cleanups.push(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await replica.exited; } });
      await until(async () => (await fetch(`http://127.0.0.1:${port}/livez`).catch(() => null))?.status === 200 || child.exitCode !== null, () => `replica ${id}\n${replica.output.slice(-2000)}`);
      await until(async () => (await fetch(`http://127.0.0.1:${port}/health`).catch(() => null))?.status === 200 || child.exitCode !== null,
        () => `replica ${id} ready\n${replica.output.slice(-2000)}`);
      assert.equal(child.exitCode, null, replica.output.slice(-2000));
      replicas[id] = replica;
      return replica;
    };
    for (const [index, id] of initial.entries()) await boot(id, ports[index]);

    // Use the shipped proxy definition with fixture addresses and a trace of nginx's own routing decision.
    // nginx checks the config with the same network arguments before starting.
    const shipped = await readFile(path.join(ROOT, "deploy/replicas-proxy.conf"), "utf8");
    assert.ok(shipped.includes("server app1:3000 ") && shipped.includes("server app2:3000 "));
    const proxyRoute = nginxHostRoutePlan({ proxyPort });
    const conf = replicaProxyConf(shipped, proxyRoute, ports, { traceUpstream: true });
    const tls = path.join(directory, "tls");
    await mkdir(tls);
    await writeFile(path.join(tls, "openssl.cnf"), "[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=DNS:localhost\n");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-config", path.join(tls, "openssl.cnf"),
      "-keyout", path.join(tls, "localhost-key.pem"), "-out", path.join(tls, "localhost.pem")], { stdio: "pipe" });
    const ca = await readFile(path.join(tls, "localhost.pem"));
    await writeFile(path.join(directory, "proxy.conf"), conf);
    const proxy = startReplicaProxy({ plan: proxyRoute, confPath: path.join(directory, "proxy.conf"), tlsDir: tls, name: `vet-ha04-proxy-${randomUUID().slice(0, 8)}` });
    cleanups.push(async () => proxy.stop());

    // Browser-shaped requests through the proxy (TLS, Origin, the session header from public/app.js).
    const call = (route, { method = "GET", body, session, timeoutMs = 60_000 } = {}) => new Promise((resolve) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = request({ hostname: "127.0.0.1", servername: "localhost", port: proxyPort, path: route, method, ca, signal: AbortSignal.timeout(timeoutMs),
        headers: { Host: `localhost:${proxyPort}`, Origin: origin, "X-Requested-With": "vet-agent", ...(session ? { "X-Vet-Session": session } : {}),
          ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}) } }, async (res) => {
        const chunks = [];
        try { for await (const chunk of res) chunks.push(chunk); resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString(), complete: true, upstream: res.headers["x-ha04-upstream"] }); }
        catch { resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString(), complete: false }); }
      });
      req.on("error", () => resolve({ status: 0, text: "", complete: false }));
      req.end(payload);
    });
    await until(async () => (await call("/livez")).status === 200, () => "the proxy");
    let turns = 0; // agent turns that reached a replica and started (each commits one agent_turn event)
    const chat = async (sessionId, message, { header = true } = {}) => {
      const response = await call("/api/chat", { method: "POST", body: { sessionId, message }, session: header ? sessionId : undefined });
      if (response.status === 200) turns++;
      return { ...response, events: ndjson(response.text) };
    };
    const newSession = async () => {
      const response = await call("/api/session", { method: "POST", body: {} });
      assert.equal(response.status, 200, response.text);
      return JSON.parse(response.text).sessionId;
    };

    // Issue one browser session. Its actual nginx home becomes A; the other running process becomes B.
    const sessionId = await newSession();
    const home = await sessionReplica(sessionId, ports, (session) => call("/livez", { session }));
    const owner = initial[home];
    const stubs = { A: providers[owner], B: providers[initial[1 - home]] };
    stubs.A.set({ type: "text", text: "Answer from A." });
    stubs.B.set({ type: "text", text: "Answer from B." });
    await t.test("#301 e2e AC1: nginx identifies the browser session home and chat reaches it", async () => {
      const first = await chat(sessionId, "Synthetic hello");
      assert.equal(first.events.at(-1)?.type, "done", `${first.status} ${first.complete} ${first.text}`);
      assert.equal(textOf(first.events), "Answer from A.", "the first chat reaches the home chosen by nginx");
      assert.deepEqual([stubs.A.requests, stubs.B.requests], [1, 0]);
    });
    const again = await chat(sessionId, "Synthetic hello again");
    assert.equal(textOf(again.events), "Answer from A.", "the session header keeps the conversation on its replica");
    assert.equal(again.events.some((event) => event.type === "notice"), false);

    // A first turn without the header (an API client) is routed anywhere and still answered.
    const headerless = await chat(await newSession(), "Synthetic hello without a header", { header: false });
    assert.equal(headerless.events.at(-1)?.type, "done", headerless.text);

    // The normal workflow: the model proposes a new patient; the turn waits for staff while the approval is pending.
    stubs.A.set({ type: "tool", name: "upsert_patient", arguments: { name: "Synthetic Juniper", species: "cat" } });
    const inFlight = chat(sessionId, "Register Synthetic Juniper, a cat");
    const pending = await until(async () => JSON.parse((await call(`/api/actions?sessionId=${sessionId}`, { session: sessionId })).text)[0], () => "a pending approval");
    await until(async () => (await count("workflow.proposal")) === 1, () => "the durable proposal event");
    const requestsBefore = { A: stubs.A.requests, B: stubs.B.requests };

    // Replica A dies mid-turn.
    replicas[owner].child.kill("SIGKILL");
    await replicas[owner].exited;
    const killed = await inFlight;
    assert.equal(killed.events.some((event) => event.type === "done"), false, "the killed turn never finished");

    // The next message routes to B. The dead turn's lease is still live, so B answers busy (never a second turn) ...
    const busy = await chat(sessionId, "Synthetic follow-up");
    assert.equal(busy.status, 409, busy.text);
    assert.equal(JSON.parse(busy.text).code, "SESSION_BUSY");
    // ... and once it expires (2 s, no renewals), B rebuilds the conversation from the transcript and says so.
    await pause(2500);
    const recovered = await chat(sessionId, "Synthetic follow-up");
    assert.equal(recovered.status, 200, recovered.text);
    const notice = recovered.events.find((event) => event.type === "notice");
    assert.equal(notice?.code, "SESSION_RECOVERED", recovered.text);
    assert.equal(textOf(recovered.events), "Answer from B.");
    assert.equal(stubs.B.requests - requestsBefore.B, 1, "B ran exactly one model request: the new turn, not a replay");
    assert.equal(stubs.A.requests, requestsBefore.A);
    assert.equal(await count("agent_session.recovered"), 1, "the recovery read is audited");
    assert.equal(killed.status, 200, "the killed turn had started streaming on A");
    assert.equal(await count("agent_turn"), turns, "one agent_turn per answered POST (the killed one included): the killed POST was not replayed to B");

    // The approval survived: still listed once on B, approvable once, and it saves one record.
    const listed = JSON.parse((await call(`/api/actions?sessionId=${sessionId}`, { session: sessionId })).text);
    assert.deepEqual(listed.map((action) => action.id), [pending.id]);
    const approved = await call(`/api/actions/${pending.id}/approve`, { method: "POST", body: { sessionId }, session: sessionId });
    assert.equal(approved.status, 200, approved.text);
    assert.notEqual((await call(`/api/actions/${pending.id}/approve`, { method: "POST", body: { sessionId }, session: sessionId })).status, 200, "approved once");
    const patients = JSON.parse((await call("/api/patients", { session: sessionId })).text);
    assert.equal(patients.filter((patient) => patient.name === "Synthetic Juniper").length, 1);
    assert.equal(await count("workflow.proposal"), 1, "no duplicate proposal");
    const transcript = (await db.query("SELECT data FROM vetscribe.chat_transcripts WHERE id = $1", [`chat:${sessionId}`])).rows[0].data;
    assert.doesNotMatch(JSON.stringify(transcript), /Juniper|Synthetic|Answer from/, "the durable transcript holds no free text");

    // A replacement replica comes up at A's address; after fail_timeout the ring sends the session back to it, and it
    // rebuilds the conversation too (it never served this session).
    await boot("A2", ports[home]);
    await pause(11_000);
    const back = await chat(sessionId, "Synthetic after replacement");
    assert.equal(textOf(back.events), "Answer from A2.", back.text);
    assert.equal(back.events.find((event) => event.type === "notice")?.code, "SESSION_RECOVERED");
    // Record values in the operational tool_call log are #245's defect (its own story and tests), so only connection
    // details are checked here.
    const secret = databaseUrl.password ? `|${databaseUrl.password.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}` : "";
    for (const replica of Object.values(replicas)) assert.doesNotMatch(replica.output, new RegExp(`DATABASE_URL|postgres://${secret}`), "no connection details in replica logs");
  });
} else {
  test("HA-04 e2e skipped: needs VET_PG_TEST_URL (PostgreSQL 16), Docker and openssl", { skip: true }, () => {});
}
