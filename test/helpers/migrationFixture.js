// #141 DB-08 fixtures: a populated, clinic-bound SQLite authority built through the real store and port, and helpers
// to reach a PostgreSQL contract schema (test/storage-contract/postgresFactory.js) as its app role or as the
// superuser (for tampering append-only rows). All data is synthetic.
import pg from "pg";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createStore } from "../../lib/store.js";
import { createSqliteAuthority } from "../../lib/storage/sqliteAuthority.js";
import { controlledLogHash } from "../../lib/controlledSubstances.js";
import { GENESIS_HASH } from "../../lib/agentMessages.js";
import { TEST_CLINIC_LOCATION } from "./app.js";

export const CLINIC = "clinic-synthetic-141";
const actor = { type: "system", id: "fixture", role: "service", clinicId: null };
const initiator = { type: "staff", id: "vet-1", role: "veterinarian", clinicId: null };
const stamp = "2026-12-01T10:00:00.000Z";

export async function populatedSqlite(t, { patients = 3, messages = 3, controlled = 2, clinicId = CLINIC } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-141-source-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const authority = createSqliteAuthority({ directory, loadLegacy: async () => ({}), migrate: async () => {} });
  const store = createStore({ patientsPath: path.join(directory, "patients.json"), visitsPath: path.join(directory, "visits.json"), authority, clinicLocation: TEST_CLINIC_LOCATION });
  const ids = [];
  for (let n = 1; n <= patients; n++) {
    const { record } = await store.mutatePatient({ name: `Synthetic ${n}`, species: n % 2 ? "cat" : "dog", owner: `Owner ${n}` }, { requestId: `seed-patient-${n}` });
    ids.push(record.id);
  }
  await store.mutatePatient({ id: ids[0], name: "Synthetic 1 renamed", species: "cat" }, { requestId: "seed-patient-edit" });
  await store.mutateVisit({ patientId: ids[0], reason: "Synthetic checkup", notes: "Synthetic note" }, { requestId: "seed-visit-1" });
  for (let n = 1; n <= messages; n++) {
    await store.appendAgentMessage({ conversationId: `conv-${Math.ceil(n / 2)}`, fromAgent: "clinic", toAgent: "rx-recommendation", initiator,
      kind: "request", content: `Synthetic consultation ${n}` }, { actor });
  }
  await authority.write(async (tx) => {
    let prev = (await tx.lastControlledSubstanceHash()) ?? GENESIS_HASH;
    for (let n = 1; n <= controlled; n++) {
      const row = { entry_id: `cs-${n}`, visit_id: "v-synthetic", patient_id: ids[0], drug_name: "Synthetic buprenorphine", fda_reference: n === 1 ? null : "NDC-0000",
        schedule: "III", quantity: 1.5 * n, units: "mL", prescribed_by: "Test Vet", dea_registration: "AN1234563", prescribed_at: stamp,
        approved_by: "vet-1", event_id: `cs-event-${n}`, prev_hash: prev };
      row.hash = controlledLogHash(prev, row);
      await tx.insertControlledSubstance(row);
      prev = row.hash;
    }
    await tx.insertCatalogFlag({ id: "flag-1", catalogVersion: "v1", patientId: ids[0], visitId: "v-synthetic", medicationIndex: 0, cfr: "21", change: "changed", confidence: "high", prescribedBy: "Test Vet", createdAt: stamp });
    await tx.insertCatalogFlag({ id: "flag-0", catalogVersion: "v1", patientId: ids[1] ?? ids[0], visitId: "v-synthetic", medicationIndex: 1, cfr: "21", change: "removed", confidence: "low", prescribedBy: null, createdAt: stamp });
    await tx.insertCatalogFlagAck({ flagId: "flag-1", actorId: "vet-1", createdAt: stamp });
    await tx.putLease({ kind: "archive", key: "global", owner: "fixture", fence: 7, expiresAt: 1767225600000, state: "released" });
    await tx.putImportRow({ rowKey: "change:legacy-1", payloadHash: "a".repeat(64), eventId: "legacy-event-1", batchId: "batch-1", sourceRef: "changes.jsonl:1", importedAt: stamp });
    // Round 9 integration: rows in every #140 and #139 table, so the round trip copies and checksums them too.
    // Binary bodies include a zero byte, and a pending archive body is set, to exercise BLOB/bytea conversion.
    await tx.insertSnapshot({ id: "20261225T000000000Z-scheduled", createdAt: stamp, trigger: "scheduled", patients: 3, visits: 1,
      clinicId, sha256: "b".repeat(64), body: Buffer.from([0x1f, 0x8b, 0x00, 0xff, 0x10]) });
    await tx.putArchiveCheckpoint({ scope: "audit", clinicId: clinicId ?? "unbound", state: { lastSequence: 4, nested: { ok: true } }, updatedAt: stamp });
    await tx.putArchivePendingBody({ scope: "audit", clinicId: clinicId ?? "unbound", body: Buffer.from([0x00, 0x01, 0xfe]), sha256: "c".repeat(64), updatedAt: stamp });
    await tx.insertAlert({ alert: "archive_backlog", severity: "warning", clinicId: clinicId ?? "unbound", at: stamp, details: { backlog: 3 }, delivery: "pending" });
    for (const table of ["oidc_states", "staff_sessions", "chat_sessions", "pending_intakes", "pending_approvals", "proposal_outcomes", "agent_jobs"]) {
      await tx.putState(table, { id: `${table}-1`, owner: table === "oidc_states" ? null : "browser", data: { kind: table, n: [1, 2] }, expiresAt: 1798200000000 });
    }
    await tx.hitRateWindow({ key: "actor:vet-1", windowMs: 60000, now: 1798170000000 });
    await tx.setMeta("migration_completed_at", stamp);
    await tx.setMeta("storage_schema_version", 1);
    if (clinicId) await tx.setMeta("clinic_id", clinicId);
  });
  const snapshot = await readAll(store, authority);
  await store.close();
  return { directory, file: authority.file, snapshot, ids };
}

// Everything a store and the port can read, for comparing two authorities.
export async function readAll(store, authority) {
  const raw = await authority.read(async (tx) => ({
    patients: await tx.listRecords("patients"), visits: await tx.listRecords("visits"),
    revisions: await tx.listRevisions(), events: await tx.listEvents({ limit: 10000 }), stats: await tx.eventStats(),
    agentMessages: await tx.listAgentMessages({ limit: 10000 }), conversations: await tx.listAgentConversations({ limit: 1000 }),
    controlled: await tx.listControlledSubstances({ limit: 10000 }), flags: await tx.listCatalogFlags(), ack: await tx.hasCatalogFlagAck("flag-1", "vet-1"),
    lease: await tx.getLease("archive", "global"), importRow: await tx.getImportRow("change:legacy-1"), importRows: await tx.importRowCount(),
    request: await tx.getRequest("seed-patient-1"), clinicId: await tx.getMeta("clinic_id"),
    agentHead: await tx.lastAgentMessageHash(), controlledHead: await tx.lastControlledSubstanceHash(),
  }));
  return { ...raw, agentChain: await store.verifyAgentMessages(), controlledChain: await store.verifyControlledSubstanceLog(), patientsApi: await store.listPatients() };
}

// SHA-256 of the SQLite file and its WAL, to prove the source was never written. A read-only open of a WAL database
// may leave an EMPTY -wal (and an -shm index); an empty WAL holds no frames, so it counts the same as an absent one.
export function sourceDigest(file) {
  return ["", "-wal"].map((suffix) => {
    const bytes = existsSync(file + suffix) ? readFileSync(file + suffix) : null;
    return `${suffix}:${bytes?.length ? createHash("sha256").update(bytes).digest("hex") : "absent"}`;
  }).join(" ");
}

// A superuser pool on the fixture schema, for tampering rows behind the append-only triggers.
export function superPool(t, schema) {
  const pool = new pg.Pool({ connectionString: process.env.VET_PG_TEST_URL, options: `-c search_path=${schema}`, max: 1 });
  t.after(() => pool.end());
  return pool;
}

export async function tamper(pool, sql, args = []) {
  const client = await pool.connect();
  try {
    await client.query("SET session_replication_role = replica"); // disables the append-only triggers for this session
    await client.query(sql, args);
  } finally {
    await client.query("RESET session_replication_role").catch(() => {});
    client.release();
  }
}

// Row counts and meta of every table in the schema, for proving nothing was written.
export async function targetSnapshot(pool) {
  const tables = (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() ORDER BY table_name")).rows.map((row) => row.table_name);
  const counts = {};
  for (const table of tables) counts[table] = Number((await pool.query(`SELECT count(*) AS n FROM "${table}"`)).rows[0].n);
  const meta = (await pool.query("SELECT key, value FROM meta ORDER BY key COLLATE \"C\"")).rows;
  const heads = (await pool.query("SELECT name, hash FROM chain_heads ORDER BY name")).rows;
  return { counts, meta, heads };
}

// A connection URL that runs as the fixture's app role (NOLOGIN roles are entered with -c role=).
export async function appRoleUrl(pool) {
  const role = (await pool.query("SELECT current_user AS name")).rows[0].name;
  const url = new URL(process.env.VET_PG_TEST_URL);
  url.searchParams.set("options", `-c role=${role}`);
  return url.toString();
}
