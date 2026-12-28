import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { migratePostgres } from "../lib/storage/postgresAuthority.js";

const dbUrl = process.env.VET_PG_TEST_URL;
const serverPath = fileURLToPath(new URL("../server.js", import.meta.url));

async function until(fn) {
  const deadline = Date.now() + 45_000;
  do {
    const value = await fn();
    if (value) return value;
    await delay(50);
  } while (Date.now() < deadline);
  assert.fail("timed out waiting for replica");
}

async function boot(t, databaseUrl) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-ha05-app-"));
  const reservation = net.createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  const child = spawn(process.execPath, [serverPath], {
    cwd: dir, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, VET_MODE: "development", VET_STORAGE: "postgres", VET_PG_SSL: "disable",
      DATABASE_URL: databaseUrl, VET_DATA_DIR: dir, HOST: "127.0.0.1", PORT: String(port), VET_DRAIN_MS: "25000" },
  });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    await rm(dir, { recursive: true, force: true });
  });
  let output = "";
  child.stdout.on("data", (data) => { output += data; });
  child.stderr.resume();
  const url = await until(() => output.match(/running at (http:\/\/127\.0\.0\.1:\d+)/)?.[1]);
  await until(async () => {
    const response = await fetch(`${url}/readyz`).catch(() => null);
    await response?.text();
    return response?.ok;
  });
  return { child, exited, url };
}

test("HA-05 AC1–AC3: a draining PostgreSQL replica finishes accepted work while its sibling serves", {
  skip: !dbUrl, timeout: 120_000,
}, async (t) => {
  const admin = new pg.Pool({ connectionString: dbUrl });
  const db = `ha05_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE DATABASE ${db}`);
  t.after(async () => {
    await admin.query(`DROP DATABASE ${db} WITH (FORCE)`);
    await admin.end();
  });
  const url = new URL(dbUrl);
  url.pathname = `/${db}`;
  const pool = new pg.Pool({ connectionString: url.href });
  try {
    await pool.query("CREATE SCHEMA vetscribe");
    await migratePostgres({ pool, schema: "vetscribe", appRole: url.username || "postgres" });
  } finally {
    await pool.end();
  }
  const a = await boot(t, url.href);
  const b = await boot(t, url.href);

  // Hold a real POST after admission but before parsing completes. It must keep its original backend.
  const body = "{}";
  const pending = request(`${a.url}/api/session`, {
    method: "POST", headers: { Expect: "100-continue", "X-Requested-With": "vet-agent",
      Origin: a.url, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
  });
  pending.flushHeaders();
  const response = once(pending, "response");
  response.catch(() => {});
  t.after(() => pending.destroy());
  await once(pending, "continue");
  await delay(50);

  const hits = [];
  const proxy = createServer(async (req, res) => {
    for (const replica of req.method === "GET" ? [a, b] : [a]) {
      const upstream = await fetch(replica.url + req.url, {
        method: req.method, headers: { "X-Requested-With": "vet-agent", Origin: replica.url },
      }).catch(() => null);
      const payload = await upstream?.text();
      hits.push([replica, upstream?.status]);
      if (req.method === "GET" && (!upstream || upstream.status === 503)) continue;
      res.writeHead(upstream?.status ?? 502);
      return res.end(payload);
    }
    res.writeHead(503).end();
  }).listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => { proxy.closeAllConnections(); proxy.close(); });
  const base = `http://127.0.0.1:${proxy.address().port}`;

  a.child.kill("SIGTERM");
  await until(async () => {
    const result = await fetch(`${a.url}/readyz`).catch(() => null);
    await result?.text();
    return result?.status === 503;
  });
  const refused = await fetch(`${a.url}/api/session`, {
    method: "POST", headers: { "X-Requested-With": "vet-agent", Origin: a.url },
  });
  assert.equal(refused.status, 503);
  assert.equal(refused.headers.get("connection"), "close");
  assert.equal((await refused.json()).code, "REPLICA_DRAINING");
  for (let i = 0; i < 10; i++) {
    for (const route of ["/readyz", "/api/patients"]) {
      const read = await fetch(base + route);
      assert.equal(read.status, 200);
      await read.text();
    }
  }
  assert.ok(hits.some(([replica, status]) => replica === a && status === 503));
  assert.ok(hits.some(([replica, status]) => replica === b && status === 200));
  assert.equal(a.child.exitCode, null);
  pending.end(body);
  const [completed] = await response;
  const chunks = [];
  for await (const chunk of completed) chunks.push(chunk);
  assert.equal(completed.statusCode, 200);
  const { sessionId } = JSON.parse(Buffer.concat(chunks));
  assert.deepEqual(await a.exited, [0, null]);
  const resumed = await fetch(`${b.url}/api/session`, {
    method: "POST", body: JSON.stringify({ sessionId }),
    headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent", Origin: b.url },
  });
  assert.equal(resumed.status, 200);
  assert.deepEqual(await resumed.json(), { sessionId });
});
