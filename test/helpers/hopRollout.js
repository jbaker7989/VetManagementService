import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import pg from "pg";

export const LEGACY_SHA = process.env.VET_342_LEGACY_REF ?? "87026260be40c646cbefa0ab0714e3fc517d3035";
export const CHECK_PENDING = { code: "AGENT_HOP_ROLLOUT_PENDING" };
export const CLINIC = "north";
export const ACTOR = { type: "system", id: "worker-342", role: "service", clinicId: CLINIC };
export const LEGACY = { conversationId: "legacy-342", fromAgent: "clinic", toAgent: "rx-recommendation", kind: "request", content: "synthetic legacy", initiator: ACTOR };
export const HOP = { ...LEGACY, conversationId: "hop-342", fromAgent: "workflow", toAgent: "visit-summary", content: "synthetic hop", depth: 1 };
export const PG_SKIP = process.env.VET_PG_TEST_URL ? false : "set VET_PG_TEST_URL for the PostgreSQL rollout fixture";
export const root = fileURLToPath(new URL("../../", import.meta.url));
const host = fileURLToPath(new URL("./hop-rollout-child.js", import.meta.url));
const execute = promisify(execFile);
const git = (args, cwd = root) => execute("git", args, { cwd, timeout: 30_000 });

export function rolloutOwnerPool(connectionString) {
  const pool = new pg.Pool({ connectionString, max: 2 });
  // pg.Pool.end() can resolve before its closing idle backend exits. The forced database drop in the fixture may
  // then terminate that backend and emit 57P01 on the ended pool. Ignore only this teardown race; active errors fail.
  pool.on("error", (error) => { if (!pool.ending) throw error; });
  return pool;
}

export async function rolloutFixture(t) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), "vet-342-"));
  const suffix = randomUUID().replaceAll("-", "");
  const db = `vet342_${suffix}`;
  const legacy = `legacy_${suffix}`, oldArchive = `oldarchive_${suffix}`;
  const bridge = `vetscribe_hop_app_${suffix}`, archive = `vetscribe_hop_archive_${suffix}`;
  const loginRoles = [legacy, oldArchive, bridge, archive];
  const password = randomUUID();
  const base = new URL(process.env.VET_PG_TEST_URL);
  const admin = new pg.Pool({ connectionString: base.href, max: 1 });
  const url = new URL(base);
  url.pathname = "/" + db;
  const owner = rolloutOwnerPool(url.href);
  const processes = [];
  const checkouts = new Map();
  t.after(async () => {
    for (const proc of processes.toReversed()) await proc.stop();
    await owner.end();
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
      for (const name of loginRoles.toReversed()) await admin.query(`DROP ROLE IF EXISTS ${name}`);
    } finally {
      await admin.end();
      for (const directory of checkouts.values()) await git(["worktree", "remove", "--force", directory]);
      await rm(scratch, { recursive: true, force: true });
    }
  });
  await admin.query(`CREATE DATABASE ${db}`);
  for (const name of loginRoles) await admin.query(`CREATE ROLE ${name} LOGIN INHERIT PASSWORD '${password}'`);
  await admin.query(`GRANT ${legacy} TO ${bridge}`);
  await admin.query(`GRANT ${oldArchive} TO ${archive}`);
  await owner.query("CREATE SCHEMA vetscribe; REVOKE ALL ON SCHEMA vetscribe FROM PUBLIC");

  function loginUrl(name) {
    const value = new URL(url);
    value.username = name;
    value.password = password;
    return value.href;
  }

  async function at(ref) {
    const { stdout } = await git(["rev-parse", "--verify", `${ref}^{commit}`]);
    const sha = stdout.trim();
    if (!checkouts.has(sha)) {
      const directory = path.join(scratch, sha.slice(0, 12));
      await git(["worktree", "add", "--detach", directory, sha]);
      checkouts.set(sha, directory);
      await symlink(path.join(root, "node_modules"), path.join(directory, "node_modules"), "dir");
    }
    return checkouts.get(sha);
  }

  async function start(release, { app = bridge, reader = archive } = {}) {
    const directory = release ? await at(release) : root;
    const { stdout: revision } = await git(["rev-parse", "HEAD"], directory);
    const proc = fork(host, [], {
      cwd: directory, execArgv: [],
      env: { ...process.env, VET_342_APP_ROOT: directory, VET_342_OWNER_URL: url.href,
        VET_342_APP_URL: loginUrl(app), VET_342_ARCHIVE_URL: loginUrl(reader), VET_342_APP_ROLE: legacy, VET_342_ARCHIVE_ROLE: oldArchive },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    const exited = once(proc, "exit");
    t.diagnostic(`reader process ${proc.pid} · ${revision.trim()} · ${process.version}`);
    let id = 0;
    async function ask(method, input) {
      if (proc.exitCode !== null || proc.signalCode) throw new Error("Rollout process already stopped");
      const callId = ++id;
      return new Promise((resolve, reject) => {
        const off = () => {
          clearTimeout(timer);
          proc.off("message", handle);
          proc.off("exit", onExit);
        };
        const fail = (error) => { off(); reject(error); };
        const onExit = (code, signal) => fail(new Error(`Rollout process ended during ${method} (${code ?? signal})`));
        const handle = (msg) => {
          if (msg.id !== callId) return;
          off();
          if (msg.error) reject(Object.assign(new Error(msg.error.message), msg.error));
          else resolve(msg.value);
        };
        const timer = setTimeout(() => fail(new Error(`Timed out waiting for ${method}`)), 20_000);
        proc.on("message", handle);
        proc.once("exit", onExit);
        proc.send({ id: callId, method, input }, (error) => { if (error) fail(error); });
      });
    }
    const child = {
      ask,
      async stop() {
        if (proc.exitCode !== null || proc.signalCode) return;
        try { await ask("close"); } finally { proc.kill(); await exited; }
      },
    };
    processes.push(child);
    return child;
  }

  async function sealLogins() {
    await admin.query(`ALTER ROLE ${legacy} NOLOGIN; ALTER ROLE ${oldArchive} NOLOGIN`);
    await owner.query(`REVOKE CONNECT ON DATABASE ${db} FROM PUBLIC; GRANT CONNECT ON DATABASE ${db} TO ${bridge}, ${archive}`);
  }

  async function activate({ logins = [bridge, archive] } = {}) {
    return execute(process.execPath, ["scripts/activate-agent-hops.js", ...logins], {
      cwd: root, env: { ...process.env, VET_STORAGE: "postgres", VET_PG_SSL: "disable", DATABASE_URL: url.href }, timeout: 20_000,
    });
  }

  async function preflight(ref, probe, login) {
    const { stdout } = await execute(process.execPath, ["--input-type=module", "-e", probe, "rollback"], {
      cwd: ref ? await at(ref) : root,
      env: { ...process.env, VET_STORAGE: "postgres", VET_PG_SSL: "disable", DATABASE_URL: loginUrl(login) }, timeout: 20_000,
    });
    return JSON.parse(stdout.trim().split("\n").at(-1));
  }

  const ledger = async (schema = "vetscribe") => (await owner.query(
    `SELECT version, checksum, min_app_version FROM ${schema}.schema_migrations ORDER BY version`)).rows;

  async function assertOverlap(old, current) {
    const prior = await old.ask("rows");
    const verified = { ok: true, count: prior.length };
    assert.deepEqual(await old.ask("verify"), verified);
    assert.deepEqual(await current.ask("verify"), verified);
    let outcome;
    try {
      const row = await current.ask("append", HOP);
      outcome = { depth: row.depth, old: await old.ask("verify"), current: await current.ask("verify") };
    } catch (error) {
      outcome = { code: error.code };
    }
    assert.deepEqual(outcome, CHECK_PENDING, "overlap must refuse a hop before a serving legacy reader can see it");
    assert.deepEqual(await old.ask("rows"), prior);
    assert.equal((await current.ask("audits")).length, prior.length, "a denied hop rolls back its audit");
    assert.equal(await current.ask("head"), prior.at(-1)?.hash ?? null);
  }

  return { directory: scratch, owner, roles: { legacy, oldArchive, bridge, archive }, loginUrl, start, ledger, sealLogins, activate, preflight, assertOverlap };
}

export async function bridgeRef() {
  if (process.env.VET_342_BRIDGE_REF) return process.env.VET_342_BRIDGE_REF;
  const { stdout } = await git(["log", "-1", "--format=%H", "--fixed-strings", "--grep=fix: preserve application identities during the hop bridge (#342)"]);
  assert.match(stdout.trim(), /^[0-9a-f]{40}$/, "the bridge revision must be reachable in the checkout");
  return stdout.trim();
}
