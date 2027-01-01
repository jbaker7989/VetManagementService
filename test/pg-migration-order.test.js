// Round 1 applies the additive #56 hop columns after the released PostgreSQL ledger (87026260).
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { createPostgresAuthority, migratePostgres } from "../lib/storage/postgresAuthority.js";

const SHIPPED = fileURLToPath(new URL("../lib/storage/migrations/pg/", import.meta.url));
const CHAT = "007-chat-transcripts.sql";
const COMPAT = "009-migration-compatibility.sql";
const HOPS = "010-agent-hops.sql";
const FLOOR = "011-agent-hop-reader-floor.sql";
const RECEIPTS = "012-agent-rerun-receipts.sql";
const PHOTOS = "013-patient-photos.sql";
const NAME = /^\d{3}-[a-z0-9-]+\.sql$/;
const shipped = () => readdirSync(SHIPPED).filter((name) => NAME.test(name)).sort();
const gitBlob = (bytes) => createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

function previousDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "vet-pg-migrations-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of shipped().filter((name) => name < HOPS)) copyFileSync(path.join(SHIPPED, name), path.join(dir, name));
  return dir;
}

test("migration order: the released migrations are unchanged and the additive migrations are appended", () => {
  const names = shipped();
  assert.deepEqual(names.slice(-6), [CHAT, COMPAT, HOPS, FLOOR, RECEIPTS, PHOTOS]);
  assert.equal(new Set(names.map((name) => name.slice(0, 3))).size, names.length);
  assert.equal(gitBlob(readFileSync(path.join(SHIPPED, CHAT))), "3aca19926b8bc54751d3bca7168c7372db14f881");
  assert.equal(gitBlob(readFileSync(path.join(SHIPPED, COMPAT))), "180d8e203af570512a93acd3eed589b38708482b");
  assert.equal(gitBlob(readFileSync(path.join(SHIPPED, HOPS))), "a3ea43efdf89d330a01149c3b6e458048ca91f51");
  assert.match(readFileSync(path.join(SHIPPED, HOPS), "utf8"), /^-- min-app-version: 1\.0\.0$/m);
});

const PG_SKIP = process.env.VET_PG_TEST_URL ? false : "set VET_PG_TEST_URL to run against PostgreSQL 16";

async function freshSchema(t) {
  const pool = new pg.Pool({ connectionString: process.env.VET_PG_TEST_URL, max: 2 });
  const suffix = randomUUID().replaceAll("-", "").slice(0, 16);
  const schema = `vet_order_${suffix}`;
  const appRole = `app_order_${suffix}`;
  await pool.query(`CREATE ROLE ${appRole} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE`);
  await pool.query(`CREATE SCHEMA ${schema}`);
  t.after(async () => { await pool.query(`DROP SCHEMA ${schema} CASCADE`); await pool.query(`DROP ROLE ${appRole}`); await pool.end(); });
  const migrate = (migrationsDir) => migratePostgres({ pool, schema, appRole, archiveReaderRole: null, migrationsDir });
  const ledger = async () => (await pool.query(`SELECT * FROM ${schema}.schema_migrations ORDER BY version`)).rows;
  const columns = async (table) => (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2", [schema, table])).rows.map((row) => row.column_name);
  return { pool, schema, migrate, ledger, columns };
}

test("migration order (PostgreSQL): a fresh schema applies all migrations and records the compatibility floor", { skip: PG_SKIP }, async (t) => {
  const f = await freshSchema(t);
  await f.migrate();
  const ledger = await f.ledger();
  assert.deepEqual(ledger.map(({ version }) => version).slice(-6), [CHAT, COMPAT, HOPS, FLOOR, RECEIPTS, PHOTOS]);
  assert.equal(ledger.at(-1).min_app_version, "1.0.0");
  assert.ok((await f.columns("chat_transcripts")).includes("expires_at"));
  const hops = await f.columns("agent_messages");
  assert.ok(hops.includes("parent_message_id") && hops.includes("depth"));
  assert.deepEqual((await f.columns("agent_rerun_receipts")).sort(), ["data", "expires_at", "id", "owner", "seq"]);
});

test("migration order (PostgreSQL): upgrades and replays the released ledger, preserving prior application readiness", { skip: PG_SKIP }, async (t) => {
  const f = await freshSchema(t);
  const migrationsDir = previousDir(t);
  await f.migrate(migrationsDir);
  const before = await f.ledger();
  assert.deepEqual(before.map(({ version }) => version).slice(-2), [CHAT, COMPAT]);
  assert.ok(!(await f.columns("agent_messages")).includes("depth"));
  await f.migrate();
  const upgraded = await f.ledger();
  assert.deepEqual(upgraded.slice(0, before.length), before);
  assert.deepEqual(upgraded.slice(before.length).map(({ version }) => version), [HOPS, FLOOR, RECEIPTS, PHOTOS]);
  await f.migrate();
  assert.deepEqual(await f.ledger(), upgraded);
  const pool = new pg.Pool({ connectionString: process.env.VET_PG_TEST_URL });
  const prior = createPostgresAuthority({ pool, schema: f.schema, migrationsDir, appVersion: "1.0.0" });
  try { await prior.ready(); } finally { await prior.close(); }
});
