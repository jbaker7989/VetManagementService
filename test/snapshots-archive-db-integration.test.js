// #140 DB-07 integration: the real store, backups, archive delivery, checkpoints, lock and alerts outbox over BOTH
// authority adapters (SQLite always; PostgreSQL 16 when VET_PG_TEST_URL is set). Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { createBackups } from "../lib/backups.js";
import { validatePolicy } from "../lib/archive/policy.js";
import { createSigner, generateSigningKeyPair } from "../lib/archive/signing.js";
import { runArchiveCycle, archiveHealth } from "../lib/archive/delivery.js";
import { verifyArchive } from "../lib/archive/verify.js";
import { createAlertSink } from "../lib/archive/alerts.js";
import { databaseCheckpoints, readCheckpoint, checkpointScope } from "../lib/archive/checkpoint.js";
import { createAuthorityRetainedSource } from "../lib/archive/authorityRetainedSource.js";
import { runRetainedArchiveCycle } from "../lib/archive/retained.js";
import { sqliteFactory } from "./storage-contract/sqliteFactory.js";
import { postgresFactory } from "./storage-contract/postgresFactory.js";
import { createMemoryArchive } from "./helpers/memoryArchive.js";

const START = Date.parse("2026-12-01T08:00:00.000Z");
const HOUR = 3600000;
const clock = () => { let now = START; const fn = () => new Date(now); fn.advance = (ms) => { now += ms; }; return fn; };
const patient = (name) => ({ name, species: "dog" });
const seeded = (name) => ({ id: `p-${name}`, name, species: "dog" });
const policy = () => validatePolicy({
  policyFormat: 1, policyVersion: "synthetic-140", status: "test", environment: "test", synthetic: true,
  target: { provider: "s3", region: "us-east-1", endpoint: "http://127.0.0.1:9", forcePathStyle: true, prefix: "test-archive" },
  classes: {
    clinical: { bucket: "t-clinical", retention: { mode: "COMPLIANCE", days: 1 } },
    "agent-messages": { bucket: "t-agent", retention: { mode: "COMPLIANCE", days: 1827 } },
    "controlled-substances": { bucket: "t-controlled", retention: { mode: "COMPLIANCE", days: 1827 } },
  },
  classification: ["storage", "patient", "agent", "clinic", "system", "visit"].map((prefix) => ({ match: `${prefix}.*`, class: "clinical" })),
  batching: { maxEvents: 2, maxBytes: 65536 },
  delivery: { maxAttempts: 1, baseDelayMs: 1, maxBatchesPerRun: 100, alertAfterMs: 3600000 },
  holds: { enabled: true, requiredApprovals: 2 },
  disposition: { enabled: true, requiredApprovals: 2 },
});

const adapters = [["SQLite", sqliteFactory]];
if (process.env.VET_PG_TEST_URL) adapters.push(["PostgreSQL", postgresFactory]);
else test("#140 integration: PostgreSQL skipped, set VET_PG_TEST_URL to run against PostgreSQL 16", { skip: true }, () => {});

for (const [name, factory] of adapters) {
  test(`#140 integration (${name}): snapshot, restore with a safety snapshot, and #80 pruning all run in the database`, async (t) => {
    const fixture = await factory(t);
    const store = fixture.makeStore();
    await store.bindClinic("north");
    const now = clock();
    const dir = path.join(fixture.directory, "backups");
    const backups = createBackups({ dir, store, now, maxSafetySnapshots: 1 });
    assert.equal(backups.authority, store.backups.authority, "the store's authority is used");
    await store.upsertPatient(patient("p1"));
    const first = await backups.snapshot("scheduled");
    now.advance(HOUR);
    await store.upsertPatient(patient("p2"));
    const safety = await backups.restoreSnapshot(first);
    assert.ok(safety);
    assert.deepEqual((await store.listPatients()).map((p) => p.name), ["p1"]);
    const listed = await backups.listSnapshots();
    assert.deepEqual(listed.map((s) => [s.id, s.trigger, s.patients]), [[first, "scheduled", 1], [safety, "before-restore", 2]]);
    assert.equal(listed[0].createdAt, new Date(START).toISOString());
    // A second safety snapshot prunes the first (maxSafetySnapshots 1); the scheduled one inside its window stays.
    now.advance(HOUR);
    await store.upsertPatient(patient("p3"));
    const shutdown = await backups.snapshot("shutdown");
    assert.deepEqual((await backups.listSnapshots()).map((s) => s.id), [first, shutdown]);
    const files = await readdir(dir).catch(() => []);
    assert.deepEqual(files.filter((n) => n.startsWith("snapshot-")), [], "no snapshot files");
  });

  test(`#140 integration (${name}): archive delivery keeps its checkpoint, lock and alerts in the database`, async (t) => {
    const fixture = await factory(t);
    const store = fixture.makeStore();
    await store.bindClinic("north");
    for (const id of ["p1", "p2", "p3"]) await store.upsertPatient(patient(id));
    const authority = store.backups.authority;
    const archivePolicy = policy();
    const kit = createMemoryArchive(archivePolicy);
    const { privateKeyPem, publicKeyPem } = generateSigningKeyPair();
    const signer = createSigner({ privateKeyPem, keyId: "synthetic-140" });
    const checkpointDir = databaseCheckpoints(authority);
    const alerts = createAlertSink({ authority });
    const run = await runArchiveCycle({ store, policy: archivePolicy, clinicId: "north", writer: kit.writer, checkpointDir, signer, alerts, nodeEnv: "test" });
    assert.equal(run.status, "ok", JSON.stringify(run));
    const state = await readCheckpoint(checkpointDir, "north");
    assert.equal(state.lastSequence, run.lastSequence);
    assert.ok(state.lastSequence >= 3);
    assert.equal((await verifyArchive({ operator: kit.operator, policy: archivePolicy, publicKeyPem, clinicId: "north" })).ok, true);
    const health = await archiveHealth({ store, checkpointDir, clinicId: "north", alertAfterMs: 3600000 });
    assert.equal(health.status, "ok", JSON.stringify(health));

    // A second archiver on another connection is refused while the first holds the lock.
    const other = fixture.make();
    t.after(() => other.close());
    const held = await other.acquireLock("archive.north.audit", { ttlMs: 5000 });
    assert.ok(held);
    const blocked = await runArchiveCycle({ store, policy: archivePolicy, clinicId: "north", writer: kit.writer, checkpointDir, signer, alerts, nodeEnv: "test" });
    assert.deepEqual([blocked.status, blocked.code], ["failed", "ARCHIVE_LOCKED"]);
    await held.release();
    const outbox = await authority.read(async (tx) => await tx.listAlerts());
    assert.deepEqual(outbox.map((a) => [a.alert, a.details.code, a.delivery]), [["archive_append_failed", "ARCHIVE_LOCKED", "none"]]);

    // The retained lanes read through the same authority (PostgreSQL has no SQLite file to open).
    await store.appendAgentMessage({ conversationId: "c-1", fromAgent: "clinic", toAgent: "rx-recommendation", kind: "request",
      content: "Synthetic consult", initiator: { type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" } },
    { actor: { type: "system", id: "clinic-agent", clinicId: "north", role: null } });
    const source = createAuthorityRetainedSource({ authority });
    const retained = await runRetainedArchiveCycle({ store, source, policy: archivePolicy, clinicId: "north", writer: kit.writer, checkpointDir, signer, alerts, nodeEnv: "test" });
    assert.equal(retained.classes["agent-messages"].status, "ok", JSON.stringify(retained));
    assert.equal(retained.classes["agent-messages"].lastSequence, 1);
    assert.equal((await readCheckpoint(checkpointScope(checkpointDir, "retained", "agent-messages"), "north")).lastSequence, 1);
  });
}
