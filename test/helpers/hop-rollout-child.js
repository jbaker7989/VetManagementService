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
  async runJob(clinicId) {
    const [{ createAgentJobs }, { createDurableState }, { createWorkflowAudit }] = await Promise.all([
      fromRelease("lib/agents/jobs.js"), fromRelease("lib/durableState.js"), fromRelease("lib/workflowAudit.js"),
    ]);
    const executor = { type: "system", id: "worker-343", role: "service", clinicId };
    const jobs = createAgentJobs({
      store, state: createDurableState({ authority }), workflow: createWorkflowAudit({ dataStore: store, executor }),
      env: {}, clinicId, runModel: () => { throw new Error("the compatibility probe must not reach a model"); },
    });
    return jobs.runOnce();
  },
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
  async exportArchive(clinicId) {
    const [{ buildManifest, batchKey, GENESIS }, { createSigner, generateSigningKeyPair },
      { RETAINED_MANIFEST_FORMAT }, { retainedEntry }] = await Promise.all([
      fromRelease("lib/archive/batch.js"), fromRelease("lib/archive/signing.js"),
      fromRelease("lib/archive/retainedRecords.js"), fromRelease("lib/storage/retainedTables.js"),
    ]);
    const { archiveClass } = retainedEntry("agent_messages");
    const prefix = "synthetic-342";
    const { privateKeyPem, publicKeyPem } = generateSigningKeyPair();
    const signer = createSigner({ privateKeyPem, keyId: "synthetic-342" });
    const records = (await commands.archive(clinicId)).map(({ record }) => record);
    const { body, firstSequence, lastSequence } = buildManifest({
      clinicId, archiveClass, policyVersion: "synthetic-342", batchIndex: 0, previousBatchHash: GENESIS,
      records, signer, format: RETAINED_MANIFEST_FORMAT,
    });
    const key = batchKey({ prefix, clinicId, archiveClass, batchIndex: 0, firstSequence, lastSequence });
    return { clinicId, archiveClass, prefix, key, publicKeyPem, body: body.toString("base64") };
  },
  async verifyArchived({ clinicId, archiveClass, prefix, key, publicKeyPem, body }) {
    const { verifyArchive } = await fromRelease("lib/archive/verify.js");
    const retention = { mode: "COMPLIANCE", days: 365 * 5 + 2 };
    const policy = { target: { prefix }, classes: { [archiveClass]: { retention } } };
    const operator = {
      role: "operator",
      verifyLock: async () => ({ ...retention, enabled: true, versioning: "Enabled" }),
      listInventory: async () => ({ versions: [{ key, versionId: "synthetic", lastModified: "2026-12-30T00:00:00Z" }], deleteMarkers: [] }),
      readVersion: async () => ({ body: Buffer.from(body, "base64"), retention: { mode: retention.mode, retainUntil: "2032-12-30T00:00:00Z" } }),
      describeVersion: async () => { throw new Error("The archive verifier should only read the listed version"); },
    };
    const report = await verifyArchive({ operator, policy, clinicId, publicKeyPem });
    return { ok: report.ok, issues: report.problems, rows: report.retained[archiveClass].rowCount };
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
