// #139 DB-06 end-to-end: two web replica processes on ONE PostgreSQL schema, signed in through the real
// authorization-code flow (loopback OIDC fixture). Sign-ins, chat sessions, OIDC state, rate limits and pending
// approvals are shared, and a pending approval outlives the replica that queued it. Needs VET_PG_TEST_URL.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { migratePostgres } from "../lib/storage/postgresAuthority.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { call, clinicEnv, ORIGIN, sha256 } from "./helpers/audit-history.js";

const url = process.env.VET_PG_TEST_URL;
const PROPOSE_TOKEN = "proposeSynthetic_0123456789abcdefghijklmn";

async function sharedSchema(t) {
  const suffix = randomUUID().replaceAll("-", "");
  const schema = `vet_${suffix}`, appRole = `app_${suffix}`, migratorRole = `migrator_${suffix}`;
  const admin = new pg.Pool({ connectionString: url, max: 1 });
  await admin.query(`CREATE ROLE ${migratorRole} NOLOGIN`);
  await admin.query(`CREATE ROLE ${appRole} NOLOGIN`);
  await admin.query(`CREATE SCHEMA ${schema} AUTHORIZATION ${migratorRole}`);
  const migrator = new pg.Pool({ connectionString: url, options: `-c role=${migratorRole} -c search_path=${schema}`, max: 1 });
  await migratePostgres({ pool: migrator, schema, appRole });
  await migrator.end();
  t.after(async () => {
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.query(`DROP ROLE ${appRole}`); await admin.query(`DROP ROLE ${migratorRole}`);
    await admin.end();
  });
  return { schema, appRole };
}

async function startReplica(t, { schema, appRole, env }) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-replica-"));
  const child = spawn(process.execPath, [path.join(import.meta.dirname, "helpers", "replica-child.js")], {
    env: { ...process.env, REPLICA_PG_URL: url, REPLICA_ROLE: appRole, REPLICA_SCHEMA: schema, REPLICA_DIR: directory, REPLICA_ENV: JSON.stringify(env) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exited = once(child, "exit");
  t.after(async () => { if (child.exitCode === null) { child.kill("SIGKILL"); await exited; } await rm(directory, { recursive: true, force: true }); });
  const [line] = await Promise.race([once(child.stdout, "data"), exited.then(() => { throw new Error(`replica exited: ${stderr.slice(0, 500)}`); })]);
  const { port } = JSON.parse(String(line).trim().split("\n")[0]);
  return { base: `http://127.0.0.1:${port}`, async stop() { child.kill("SIGTERM"); const [code] = await exited; return code; } };
}

// Starts the authorization-code flow on one replica and returns the callback for any replica to complete.
async function beginSignIn(replica, provider) {
  const login = await call(replica.base, "/auth/login");
  assert.equal(login.status, 302);
  const state = /__Host-vet-oidc=([^;]+)/.exec(login.headers["set-cookie"].find((cookie) => cookie.startsWith("__Host-vet-oidc=")))[1];
  const authorize = new URL(login.headers.location);
  const authorized = await call(provider.issuer, `${authorize.pathname}${authorize.search}`);
  const callback = new URL(authorized.headers.location);
  return { route: `${callback.pathname}${callback.search}`, headers: { Cookie: `__Host-vet-oidc=${state}` } };
}
const staffHeaders = (signedIn) => ({
  Cookie: `__Host-vet-staff=${/__Host-vet-staff=([^;]+)/.exec(signedIn.headers["set-cookie"].find((value) => value.startsWith("__Host-vet-staff=")))[1]}`,
  Origin: ORIGIN, "X-Requested-With": "vet-agent", "Content-Type": "application/json",
});
const machine = { Authorization: `Bearer ${PROPOSE_TOKEN}`, Origin: ORIGIN, "Content-Type": "application/json" };

if (url) {
  test("e2e: two replicas on one PostgreSQL share sign-ins, sessions, OIDC state, rate limits and pending approvals", { timeout: 120000 }, async (t) => {
    const provider = await startOidcProvider({ subject: "oidc|admin-1" });
    t.after(() => provider.close());
    const shared = await sharedSchema(t);
    const env = { ...clinicEnv({ issuer: provider.issuer }),
      VET_API_CLIENTS: JSON.stringify([{ id: "mcp-bridge", sha256: sha256(PROPOSE_TOKEN), permissions: ["propose"] }]) };
    const a = await startReplica(t, { ...shared, env });
    const b = await startReplica(t, { ...shared, env });

    // A sign-in begun on A completes on B (shared OIDC state); the session cookie works on both replicas.
    const flow = await beginSignIn(a, provider);
    const signedIn = await call(b.base, flow.route, { headers: flow.headers });
    assert.equal(signedIn.status, 302, "the callback is accepted by the other replica");
    const staff = staffHeaders(signedIn);
    for (const replica of [a, b]) {
      const me = await call(replica.base, "/api/me", { headers: staff });
      assert.equal(me.status, 200);
      assert.equal(JSON.parse(me.body).role, "admin");
    }
    // The OIDC state is single use: replaying the same callback on either replica is refused.
    for (const replica of [a, b]) assert.equal((await call(replica.base, flow.route, { headers: flow.headers })).status, 401);

    // A chat session issued by A is resumed by B.
    const sessionId = JSON.parse((await call(a.base, "/api/session", { method: "POST", headers: staff, body: {} })).body).sessionId;
    assert.equal(JSON.parse((await call(b.base, "/api/session", { method: "POST", headers: staff, body: { sessionId } })).body).sessionId, sessionId);

    // Rate limits are shared: three chat requests per window in total, whichever replica serves them.
    const statuses = [];
    for (const replica of [a, b, a, b]) statuses.push((await call(replica.base, "/api/chat", { method: "POST", headers: staff, body: { sessionId, message: "" } })).status);
    assert.deepEqual(statuses, [400, 400, 400, 429]);

    // An MCP proposal queued on A outlives A: B lists it, approves it and reports the durable outcome.
    const queued = await call(a.base, "/api/integrations/proposals", { method: "POST", headers: machine, body: { tool: "upsert_patient", params: { name: "Synthetic Replica Dog", species: "dog" } } });
    assert.equal(queued.status, 202, queued.body);
    const { id } = JSON.parse(queued.body);
    assert.equal(await a.stop(), 0, "replica A shuts down cleanly with the approval pending");
    const listed = JSON.parse((await call(b.base, `/api/actions?sessionId=${sessionId}`, { headers: staff })).body);
    assert.deepEqual(listed.map((action) => [action.id, action.source]), [[id, "integration"]]);
    const approved = await call(b.base, `/api/actions/${id}/approve`, { method: "POST", headers: staff, body: { sessionId } });
    assert.equal(approved.status, 200, approved.body);
    const outcome = JSON.parse((await call(b.base, `/api/integrations/proposals/${id}`, { headers: machine })).body);
    assert.equal(outcome.status, "approved");
    assert.equal(outcome.record.name, "Synthetic Replica Dog");

    // Removing a subject from the staff mapping still ends its sessions at the restart that applies it.
    const c = await startReplica(t, { ...shared, env: { ...env, VET_STAFF_MEMBERS: JSON.stringify([{ sub: "oidc|vet-1", id: "vet-1", role: "veterinarian" }]) } });
    assert.equal((await call(c.base, "/api/me", { headers: staff })).status, 401, "an unmapped subject's durable session is refused");
    assert.equal(await c.stop(), 0);

    // B signs out: the session is gone for every replica.
    assert.equal((await call(b.base, "/api/logout", { method: "POST", headers: staff, body: {} })).status, 200);
    assert.equal((await call(b.base, "/api/me", { headers: staff })).status, 401);
  });
} else {
  test("e2e: two-replica test skipped: set VET_PG_TEST_URL to run against PostgreSQL 16", { skip: true }, () => {});
}
