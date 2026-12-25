// #142 DB-09 PostgreSQL fixture: a throwaway database with schema `vetscribe` (the fixed PG_SCHEMA the CLIs use),
// and three real LOGIN roles with random synthetic passwords: a migrator that owns the schema, the app role and the
// archive reader. Nothing is shared with other tests; the database and roles are dropped afterwards.
// Synthetic data only.
import pg from "pg";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createStore } from "../../lib/store.js";
import { createPostgresAuthority, migratePostgres } from "../../lib/storage/postgresAuthority.js";
import { controlledLogHash, GENESIS_HASH } from "../../lib/controlledSubstances.js";

export const PG_SKIP = process.env.VET_PG_TEST_URL ? false : "set VET_PG_TEST_URL to run against PostgreSQL 16";
export const SCHEMA = "vetscribe";
const staff = { type: "staff", id: "vet-1", role: "veterinarian", clinicId: "north" };
const system = { type: "system", id: "clinic-agent", role: null, clinicId: "north" };

export async function readerFixture(t, { clinicId = "north", messages = 3, controlled = 2, migrate = true } = {}) {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 20);
  const database = `vet_db09_${suffix}`;
  const roles = { migrator: `mig_${suffix}`, app: `app_${suffix}`, reader: `rdr_${suffix}` };
  const passwords = Object.fromEntries(Object.keys(roles).map((name) => [name, `pw${randomBytes(18).toString("hex")}`]));
  const base = new URL(process.env.VET_PG_TEST_URL);
  const cluster = new pg.Pool({ connectionString: base.toString(), max: 1 });
  const urlFor = (role, { db = database } = {}) => {
    const url = new URL(base.toString());
    url.username = roles[role] ?? role;
    url.password = passwords[role] ?? "";
    url.pathname = `/${db}`;
    return url.toString();
  };
  const superUrl = (() => { const url = new URL(base.toString()); url.pathname = `/${database}`; return url.toString(); })();
  await cluster.query(`CREATE DATABASE ${database}`);
  for (const [name, role] of Object.entries(roles)) {
    await cluster.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${passwords[name]}'`);
  }
  const admin = new pg.Pool({ connectionString: superUrl, max: 1 });
  await admin.query(`CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${roles.migrator}`);
  const pools = [];
  const pool = (role, max = 2) => { const p = new pg.Pool({ connectionString: urlFor(role), max }); pools.push(p); return p; };
  const migrator = pool("migrator", 1);
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-db09-"));
  const authorities = [];
  const appAuthority = () => { const a = createPostgresAuthority({ pool: pool("app"), schema: SCHEMA }); authorities.push(a); return a; };

  t.after(async () => {
    for (const a of authorities) await a.close().catch(() => {});
    for (const p of pools) await p.end().catch(() => {});
    await admin.end().catch(() => {});
    // pool.end() resolves before every backend has gone; a forced drop would kill a closing client mid-shutdown.
    for (let i = 0; i < 100; i++) {
      const { rows: [{ n }] } = await cluster.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1", [database]);
      if (n === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await cluster.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    for (const role of Object.values(roles)) await cluster.query(`DROP ROLE IF EXISTS ${role}`);
    await cluster.end();
    await rm(directory, { recursive: true, force: true });
  });

  const runMigrate = (options = {}) => migratePostgres({ pool: migrator, schema: SCHEMA, appRole: roles.app, archiveReaderRole: roles.reader, ...options });
  if (migrate) await runMigrate();

  const fixture = {
    database, roles, passwords, admin, migrator, pool, urlFor, superUrl, directory, appAuthority, runMigrate, clinicId,
    async seed({ messages: m = messages, controlled: c = controlled } = {}) {
      const authority = appAuthority();
      const store = createStore({ patientsPath: path.join(directory, "patients.json"), visitsPath: path.join(directory, "visits.json"), authority });
      await store.bindClinic(clinicId);
      for (let n = 1; n <= m; n++) {
        await store.appendAgentMessage({ conversationId: `conv-${n}`, fromAgent: "clinic", toAgent: "rx-recommendation", kind: "request",
          content: `Synthetic consult ${n}`, initiator: staff }, { actor: system });
      }
      await authority.write(async (tx) => {
        let prev = (await tx.lastControlledSubstanceHash()) ?? GENESIS_HASH;
        for (let n = 1; n <= c; n++) {
          const row = { entry_id: `cs-${n}`, visit_id: "v-synthetic", patient_id: "p-synthetic", drug_name: "Synthetic buprenorphine", fda_reference: null,
            schedule: "III", quantity: n, units: "mL", prescribed_by: "Test Vet", dea_registration: "AN1234563", prescribed_at: new Date().toISOString(),
            approved_by: "vet-1", event_id: `cs-event-${n}`, prev_hash: prev };
          row.hash = controlledLogHash(prev, row);
          await tx.insertControlledSubstance(row);
          prev = row.hash;
        }
      });
      return store;
    },
    // Superuser view of the retained rows, for "unchanged" comparisons.
    async retainedDigest() {
      const q = async (sql) => (await admin.query(sql)).rows;
      return {
        agent: await q(`SELECT seq, message_id, content, prev_hash, hash FROM ${SCHEMA}.agent_messages ORDER BY seq`),
        controlled: await q(`SELECT seq, entry_id, quantity, prev_hash, hash FROM ${SCHEMA}.controlled_substance_log ORDER BY seq`),
        audit: await q(`SELECT sequence, event_id, fingerprint FROM ${SCHEMA}.audit_events ORDER BY sequence`),
      };
    },
  };
  return fixture;
}
