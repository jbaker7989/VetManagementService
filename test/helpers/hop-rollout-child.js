// IPC host for unmodified, bridge and current release modules. Each process owns its pools.
import path from "node:path";
import pg from "pg";
import { pathToFileURL } from "node:url";

const fromRelease = (name) => import(pathToFileURL(path.join(process.env.VET_342_APP_ROOT, name)));
const { createPostgresAuthority, migratePostgres } = await fromRelease("lib/storage/postgresAuthority.js");
const { createStore } = await fromRelease("lib/store.js");
const role = process.env.VET_342_APP_ROLE;
const pool = new pg.Pool({ connectionString: process.env.VET_342_APP_URL, max: 1 });
pool.on("error", () => {});
const authority = createPostgresAuthority({ pool });
const store = createStore({ authority, patientsPath: "patients.json", visitsPath: "visits.json" });
let archive;

const commands = {
  async migrate() {
    const owner = new pg.Pool({ connectionString: process.env.VET_342_OWNER_URL, max: 1 });
    try {
      await migratePostgres({ pool: owner, appRole: role, archiveReaderRole: process.env.VET_342_ARCHIVE_ROLE });
    } finally { await owner.end(); }
  },
  ready: () => authority.ready(),
  bind: (clinic) => store.bindClinic(clinic),
  append: (input) => store.appendAgentMessage(input, { actor: input.initiator }),
  verify: () => store.verifyAgentMessages(),
  rows: () => store.listAgentMessages(),
  audits: () => store.listAuditEvents({ action: "agent.message" }),
  head: () => authority.read((tx) => tx.lastAgentMessageHash()),
  pid: async () => (await pool.query("SELECT pg_backend_pid() AS pid")).rows[0].pid,
  async archive(clinicId) {
    if (!archive) {
      const { openArchiveReaderSource } = await fromRelease("lib/archive/archiveReader.js");
      const reader = new pg.Pool({ connectionString: process.env.VET_342_ARCHIVE_URL, max: 1 });
      reader.on("error", () => {});
      archive = openArchiveReaderSource({ pool: reader, clinicId });
    }
    const { projectRetainedRow, retainedRecordProblems } = await fromRelease("lib/archive/retainedRecords.js");
    const { sourceRowHash } = await fromRelease("lib/archive/verify.js");
    const table = "agent_messages";
    return (await archive.listRows(table)).map((raw) => {
      const record = projectRetainedRow(table, raw, { clinicId });
      const verified = sourceRowHash ? sourceRowHash(table, record.row) === record.row.hash : undefined;
      return { record, issues: retainedRecordProblems(record, { clinicId, table }), verified };
    });
  },
  async close() {
    await archive?.close();
    await store.close();
  },
};

process.on("message", async ({ id, method, input }) => {
  try {
    process.send({ id, value: await commands[method](input) });
  } catch (error) {
    process.send({ id, error: { message: error.message, code: error.code, causeCode: error.cause?.code } });
  }
});
