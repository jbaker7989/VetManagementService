// #56 integration blocker: PostgreSQL migration numbering with #253. #253 (HA-04, branch r16-180) ships
// 007-chat-transcripts.sql; #56 MA-14 must therefore be 008-agent-hops.sql. Every shipped migration has its own
// three-digit number, and with #253's file present the runner applies 007 chat transcripts then 008 agent hops,
// each exactly once, whether both arrive together or #253 lands after #56 has been deployed.
// test/fixtures/pg-migrations-253/007-chat-transcripts.sql is a byte-identical copy of #253's file (git blob
// 3aca19926b8bc54751d3bca7168c7372db14f881); once #253 is integrated the shipped file is used and must match it.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { migratePostgres } from "../lib/storage/postgresAuthority.js";

const SHIPPED = fileURLToPath(new URL("../lib/storage/migrations/pg/", import.meta.url));
const CHAT_253 = fileURLToPath(new URL("./fixtures/pg-migrations-253/007-chat-transcripts.sql", import.meta.url));
const CHAT_253_BLOB = "3aca19926b8bc54751d3bca7168c7372db14f881";
const NAME = /^\d{3}-[a-z0-9-]+\.sql$/;
const shipped = () => readdirSync(SHIPPED).filter((name) => NAME.test(name)).sort();
const gitBlob = (bytes) => createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

// The shipped migrations plus #253's chat-transcripts migration (the shipped copy once #253 is integrated).
function combinedDir(t, { withChat = true } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "vet-pg-migrations-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of shipped()) copyFileSync(path.join(SHIPPED, name), path.join(dir, name));
  if (withChat && !existsSync(path.join(dir, "007-chat-transcripts.sql"))) copyFileSync(CHAT_253, path.join(dir, "007-chat-transcripts.sql"));
  return dir;
}

test("migration order: the hop migration is 008-agent-hops.sql and every migration, with #253's 007, has a unique number", (t) => {
  assert.equal(gitBlob(readFileSync(CHAT_253)), CHAT_253_BLOB, "the fixture is #253's file byte for byte");
  if (existsSync(path.join(SHIPPED, "007-chat-transcripts.sql"))) {
    assert.equal(gitBlob(readFileSync(path.join(SHIPPED, "007-chat-transcripts.sql"))), CHAT_253_BLOB, "integrated #253 file unchanged");
  }
  assert.ok(shipped().includes("008-agent-hops.sql"), "MA-14 ships as 008");
  assert.ok(!shipped().some((name) => name.startsWith("007-") && name !== "007-chat-transcripts.sql"), "007 is reserved for #253");
  const combined = readdirSync(combinedDir(t)).filter((name) => NAME.test(name)).sort();
  assert.equal(new Set(combined.map((name) => name.slice(0, 3))).size, combined.length, `unique numbers: ${combined.join(", ")}`);
  assert.deepEqual(combined.slice(-2), ["007-chat-transcripts.sql", "008-agent-hops.sql"]);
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
  const migrate = (dir) => migratePostgres({ pool, schema, appRole, archiveReaderRole: null, migrationsUrl: pathToFileURL(`${dir}${path.sep}`) });
  // Physical insertion order (fresh table, no updates or deletes) is the order the runner applied them in one run.
  const applied = async () => (await pool.query(`SELECT version FROM ${schema}.schema_migrations ORDER BY applied_at, ctid`)).rows.map((row) => row.version);
  const columns = async (table) => (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2", [schema, table])).rows.map((row) => row.column_name);
  return { pool, schema, migrate, applied, columns };
}

test("migration order (PostgreSQL): a fresh schema applies 007 chat transcripts then 008 agent hops, each exactly once across replays", { skip: PG_SKIP }, async (t) => {
  const f = await freshSchema(t);
  const dir = combinedDir(t);
  await f.migrate(dir);
  await f.migrate(dir); // replay: nothing applied twice, checksums still match
  const versions = await f.applied();
  assert.deepEqual(versions, readdirSync(dir).filter((name) => NAME.test(name)).sort(), "every migration once, in number order");
  assert.deepEqual(versions.slice(-2), ["007-chat-transcripts.sql", "008-agent-hops.sql"]);
  assert.ok((await f.columns("chat_transcripts")).includes("expires_at"));
  const hops = await f.columns("agent_messages");
  assert.ok(hops.includes("parent_message_id") && hops.includes("depth"));
});

test("migration order (PostgreSQL): #56 deployed first, then #253 adds 007 later; both are applied exactly once", { skip: PG_SKIP }, async (t) => {
  const f = await freshSchema(t);
  await f.migrate(combinedDir(t, { withChat: false }));
  const before = await f.applied();
  assert.ok(before.includes("008-agent-hops.sql"));
  const both = combinedDir(t);
  await f.migrate(both);
  await f.migrate(both);
  const versions = await f.applied();
  assert.deepEqual([...versions].sort(), readdirSync(both).filter((name) => NAME.test(name)).sort());
  assert.equal(versions.length, new Set(versions).size, "no version applied twice");
  assert.equal(versions.at(-1), "007-chat-transcripts.sql", "the late 007 is applied by the later run, after 008");
  assert.ok((await f.columns("chat_transcripts")).length > 0);
});
