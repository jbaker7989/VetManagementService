// Cycle 3 independent Claude review: adversarial regression tests for #21 (legacy history import), #24 (atomic
// assignment) and #18 (archive software lane) that run in the ordinary Node suite. Real SQLite, real child
// processes, the real CLI and a real loopback HTTP server driven by the real AWS SDK; nothing essential is mocked.
// Synthetic data only. Real Object Lock provider checks live in test/archive/cycle3-claude-review.archive.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createStore } from "../lib/store.js";
import { runLegacyHistoryImport } from "../lib/legacyHistoryImport.js";
import { AUTHORITY_FILE, AUTHORITY_MARKER } from "../lib/storage/sqliteAuthority.js";
import { validatePolicy } from "../lib/archive/policy.js";
import { validateHoldCase, validateDispositionManifest } from "../lib/archive/holds.js";
import { createOperatorTransport } from "../lib/archive/s3Transport.js";
import { planReconcile } from "../lib/archive/reconcile.js";
import { initialState } from "../lib/archive/checkpoint.js";
import { importLegacyFixture } from "./helpers/legacyJson.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const LEGACY_CLI = path.join(ROOT, "scripts", "legacy-history-import.js");
const LOCK_CHILD = path.join(ROOT, "test", "helpers", "claude-review-lock-child.js");
const ASSIGN_CHILD = path.join(ROOT, "test", "helpers", "claude-review-assign-child.js");
const staff = { type: "staff", id: "vet-1", clinicId: "north", role: "veterinarian" };

async function tempDir(t, prefix) {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function run(file, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...args], { cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

// A pre-#15 legacy JSON volume that has NOT been cut over: no authority, no marker, no retained copy.
async function unmigratedVolume(t) {
  const dir = await tempDir(t, "vet-c3r-unmigrated-");
  await mkdir(path.join(dir, "backups"), { recursive: true });
  await writeFile(path.join(dir, "patients.json"), JSON.stringify([{ id: "p-0001", name: "Review Cat", species: "cat" }]));
  await writeFile(path.join(dir, "visits.json"), "[]");
  await writeFile(path.join(dir, "backups", "changes.jsonl"), `${JSON.stringify({
    id: "rv000001", at: "2026-01-10T08:00:00.000Z", source: "ui", actor: staff, type: "patient", recordId: "p-0001", before: null, after: { id: "p-0001" },
  })}\n`);
  return dir;
}
const untouched = (dir) => {
  assert.equal(existsSync(path.join(dir, AUTHORITY_FILE)), false, "no authority database was created");
  assert.equal(existsSync(path.join(dir, AUTHORITY_MARKER)), false, "no authority marker was written");
  assert.deepEqual(readdirSync(path.join(dir, "backups")).filter((name) => name.startsWith("legacy-import-")), [], "no cutover copy was retained");
};

test("C3R #21 e2e: inventory, dry-run and apply on a volume that was never cut over refuse value-free and leave it untouched", async (t) => {
  for (const command of ["inventory", "dry-run", "apply"]) {
    const dir = await unmigratedVolume(t);
    const result = await run(LEGACY_CLI, [command, "--data-dir", dir, "--clinic-id", "north"]);
    assert.equal(result.code, 2, `${command} refuses (exit 2): ${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /AUTHORITY_ABSENT/, `${command} names the refusal code`);
    assert.ok(!result.stdout.includes(dir) && !result.stdout.includes("Review Cat"), "no path or record value in output");
    untouched(dir);
  }
});

test("C3R #21 integration: the import library refuses before opening (and so before cutting over) an absent authority", async (t) => {
  const dir = await unmigratedVolume(t);
  const store = createStore({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json") });
  try {
    const report = await runLegacyHistoryImport({ store, dataDir: dir, clinicId: "north", mode: "dry-run" });
    assert.equal(report.status, "refused");
    assert.equal(report.code, "AUTHORITY_ABSENT");
  } finally {
    await store.close();
  }
  untouched(dir);
});

test("C3R #18 integration (real processes): a stale lock left by a dead archiver is reclaimed by exactly one of several concurrent archivers", async (t) => {
  const TRIALS = 12;
  const PROCS = 4;
  for (let trial = 0; trial < TRIALS; trial += 1) {
    const dir = await tempDir(t, "vet-c3r-lock-");
    const sync = await tempDir(t, "vet-c3r-lock-sync-");
    // A lock from a process on THIS host that no longer exists (the crash-recovery reclaim path).
    await writeFile(path.join(dir, "north.lock"), JSON.stringify({ pid: 2 ** 22 + 12345 + trial, host: os.hostname(), at: "2026-12-12T00:00:00.000Z" }));
    const children = Array.from({ length: PROCS }, () => run(LOCK_CHILD, [dir, sync, "300"]));
    await new Promise((resolve) => setTimeout(resolve, 400)); // every child is up and polling for "go"
    await writeFile(path.join(sync, "go"), "1");
    const outputs = (await Promise.all(children)).map((r) => r.stdout.trim());
    const holders = outputs.filter((line) => line === "GOT").length;
    assert.equal(holders, 1, `trial ${trial}: exactly one archiver holds the exclusive lock, got ${JSON.stringify(outputs)}`);
    assert.ok(outputs.filter((line) => line !== "GOT").every((line) => line === "NO ARCHIVE_LOCKED"), JSON.stringify(outputs));
  }
  // A lock whose holder is alive is never reclaimed.
  const dir = await tempDir(t, "vet-c3r-lock-live-");
  const sync = await tempDir(t, "vet-c3r-lock-live-sync-");
  await writeFile(path.join(dir, "north.lock"), JSON.stringify({ pid: process.pid, host: os.hostname(), at: "2026-12-12T00:00:00.000Z" }));
  const live = run(LOCK_CHILD, [dir, sync, "50"]);
  await writeFile(path.join(sync, "go"), "1");
  assert.equal((await live).stdout.trim(), "NO ARCHIVE_LOCKED");
});

// ---- #18 hold / disposition cases are bound to the configured clinic's archive key space ----
function policy() {
  return validatePolicy({
    policyFormat: 1, policyVersion: "synthetic-review-1", status: "test", environment: "test", synthetic: true,
    target: { provider: "s3", region: "us-east-1", endpoint: "http://127.0.0.1:9", forcePathStyle: true, prefix: "review-archive" },
    classes: { clinical: { bucket: "r-clinical", retention: { mode: "COMPLIANCE", days: 1 } }, security: { bucket: "r-security", retention: { mode: "COMPLIANCE", days: 1 } } },
    classification: [{ match: "patient.*", class: "clinical" }, { match: "auth.*", class: "security" }],
    batching: { maxEvents: 3, maxBytes: 65536 }, delivery: { maxAttempts: 2, baseDelayMs: 10, maxBatchesPerRun: 5, alertAfterMs: 1000 },
    holds: { enabled: true, requiredApprovals: 2 }, disposition: { enabled: true, requiredApprovals: 2 },
  });
}
const key = ({ prefix = "review-archive", clinic = "north", cls = "clinical" } = {}) => `${prefix}/clinics/${clinic}/${cls}/batches/000000000000-000000000000001-000000000000003.json`;

test("C3R #18 unit: hold cases and disposition manifests may only name exact versions in the configured clinic's own archive keys", () => {
  const p = policy();
  const approvals = [{ by: "synthetic-owner", role: "compliance_owner" }, { by: "synthetic-security", role: "security_operator" }];
  const holdCase = (object) => ({ caseId: "SYN-C3R-1", synthetic: true, reason: "investigation", approvals, objects: [{ archiveClass: "clinical", versionId: "v1", ...object }] });
  const manifest = (object) => ({ manifestId: "SYN-C3R-D1", synthetic: true, approvals, objects: [{ archiveClass: "clinical", versionId: "v1", ...object }] });

  assert.doesNotThrow(() => validateHoldCase(p, holdCase({ key: key() }), { clinicId: "north" }));
  assert.doesNotThrow(() => validateDispositionManifest(p, manifest({ key: key() }), { clinicId: "north" }));
  const refusedKeys = {
    "another clinic's batch": key({ clinic: "south" }),
    "another archive prefix": key({ prefix: "other-archive" }),
    "a batch of a different class than declared": key({ cls: "security" }),
    "an arbitrary object in the bucket": "k1",
    "a traversal-shaped key": "review-archive/clinics/north/clinical/batches/../../south/clinical/batches/000000000000-000000000000001-000000000000003.json",
  };
  for (const [label, refused] of Object.entries(refusedKeys)) {
    assert.throws(() => validateHoldCase(p, holdCase({ key: refused }), { clinicId: "north" }), { code: "HOLD_CASE_INVALID" }, `hold: ${label}`);
    assert.throws(() => validateDispositionManifest(p, manifest({ key: refused }), { clinicId: "north" }), { code: "DISPOSITION_MANIFEST_INVALID" }, `disposition: ${label}`);
  }
  // Without a configured clinic there is no key space to bind to: refuse instead of acting bucket-wide.
  assert.throws(() => validateHoldCase(p, holdCase({ key: key() })), { code: "HOLD_CASE_INVALID" });
  assert.throws(() => validateDispositionManifest(p, manifest({ key: key() })), { code: "DISPOSITION_MANIFEST_INVALID" });
});

// ---- #18 bounded object reads over a real HTTP boundary with the real AWS SDK ----
async function oversizedObjectServer(t, { advertise }) {
  const state = { sent: 0 };
  const chunk = Buffer.alloc(64 * 1024, 0x20);
  const total = 128 * 1024 * 1024;
  const server = http.createServer((request, response) => {
    request.resume();
    response.writeHead(200, { "content-type": "application/json", ...(advertise ? { "content-length": String(total) } : {}) });
    const pump = () => {
      while (state.sent < total) {
        state.sent += chunk.length;
        if (!response.write(chunk)) return response.once("drain", pump);
      }
      return response.end();
    };
    response.on("close", () => { state.closed = true; });
    pump();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  return { endpoint: `http://127.0.0.1:${server.address().port}`, state };
}

test("C3R #18 integration (real HTTP + AWS SDK): an oversized archive object is refused before its body is buffered, with or without a declared length", async (t) => {
  for (const advertise of [true, false]) {
    const { endpoint, state } = await oversizedObjectServer(t, { advertise });
    const p = validatePolicy({ ...structuredClone(policy()), target: { provider: "s3", region: "us-east-1", endpoint, forcePathStyle: true, prefix: "review-archive" } });
    const operator = createOperatorTransport({ policy: p, credentials: { accessKeyId: "SYNTHETIC", secretAccessKey: "synthetic-secret" }, requestTimeoutMs: 20000 });
    try {
      await assert.rejects(operator.readVersion({ archiveClass: "clinical", key: key(), versionId: "v1" }), { code: "ARCHIVE_OBJECT_TOO_LARGE" });
    } finally {
      operator.close();
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    const limit = advertise ? 4 * 1024 * 1024 : 64 * 1024 * 1024;
    assert.ok(state.sent < limit, `advertise=${advertise}: reader stopped early (server sent ${state.sent} bytes of 134217728)`);
  }
});

// ---- #18 operator reconcile: partial-prefix and mismatched acknowledgements fail safe ----
test("C3R #18 unit: reconcile quarantines a partial-prefix archive, a mismatched pending object and an archive behind the checkpoint", () => {
  const pending = { state: "reconcile_required", archiveClass: "clinical", key: "k-pending", batchIndex: 2, previousBatchHash: "h1", batchHash: "h2", sha256: "s2", firstSequence: 7, lastSequence: 9, eventCount: 3 };
  const state = { ...initialState("north"), lastSequence: 6, eventCount: 6, classes: { clinical: { nextBatchIndex: 2, lastBatchHash: "h1" } }, pending };
  const events = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({ sequence: from + i, eventHash: `e${from + i}` }));
  const source = (sequence) => `e${sequence}`;
  const batch = (extra) => ({ archiveClass: "clinical", batchIndex: 2, batchHash: "h2", sha256: "s2", ...extra });

  // Another object acknowledged only a PREFIX (7..8) of the pending range under a different key.
  assert.deepEqual(planReconcile({ state, report: { ok: true, lastSequence: 8, eventCount: 8, batches: [batch({ key: "k-other", lastSequence: 8 })], events: events(1, 8) }, sourceHash: source }),
    { decision: "quarantine", code: "pending_range_conflict" });
  // The pending key exists with different bytes.
  assert.deepEqual(planReconcile({ state, report: { ok: true, lastSequence: 9, eventCount: 9, batches: [batch({ key: "k-pending", sha256: "other" })], events: events(1, 9) }, sourceHash: source }),
    { decision: "quarantine", code: "pending_object_mismatch" });
  // Archived evidence beyond the checkpoint that differs from the source.
  assert.deepEqual(planReconcile({ state, report: { ok: true, lastSequence: 9, eventCount: 9, batches: [batch({ key: "k-pending" })], events: events(1, 9) }, sourceHash: (s) => (s === 8 ? "forged" : `e${s}`) }),
    { decision: "quarantine", code: "source_mismatch" });
  // The archive is behind what the checkpoint claims was acknowledged.
  assert.deepEqual(planReconcile({ state, report: { ok: true, lastSequence: 5, eventCount: 5, batches: [], events: events(1, 5) }, sourceHash: source }),
    { decision: "quarantine", code: "archive_behind_checkpoint" });
  // The exact pending object acknowledged: the checkpoint advances through it.
  const advanced = planReconcile({ state, report: { ok: true, lastSequence: 9, eventCount: 9, batches: [batch({ key: "k-pending" })], events: events(1, 9) }, sourceHash: source });
  assert.equal(advanced.decision, "advance");
  assert.equal(advanced.state.lastSequence, 9);
  assert.equal(advanced.state.pending, null);
  assert.deepEqual(advanced.state.classes.clinical, { nextBatchIndex: 3, lastBatchHash: "h2" });
});

// ---- #24 the same logical request retried concurrently from two processes ----
async function boundClinicWithPatient(t) {
  const dir = await tempDir(t, "vet-c3r-assign-");
  await writeFile(path.join(dir, "patients.json"), JSON.stringify([{ id: "p-0001", name: "Retry Cat", species: "cat" }, { id: "p-0002", name: "Principal Cat", species: "cat" }]));
  await writeFile(path.join(dir, "visits.json"), "[]");
  await importLegacyFixture(dir); // #209: explicit import
  const store = createStore({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json") });
  await store.bindClinic("north");
  await store.close();
  return dir;
}

async function race(t, dir, specs) {
  const sync = await tempDir(t, "vet-c3r-assign-sync-");
  const children = specs.map((spec) => {
    const child = spawn(process.execPath, [ASSIGN_CHILD, dir, sync, JSON.stringify(spec)], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    const armed = new Promise((resolve) => child.stdout.on("data", () => { if (stdout.includes("armed")) resolve(); }));
    const done = once(child, "close").then(() => JSON.parse(stdout.trim().split("\n").at(-1)));
    return { armed, done };
  });
  await Promise.all(children.map((c) => c.armed));
  await writeFile(path.join(sync, "go"), "1");
  return Promise.all(children.map((c) => c.done));
}

test("C3R #24 integration (two real processes, real SQLite): a concurrent retry of one request commits once; the same request ID from another principal is 409", async (t) => {
  const dir = await boundClinicWithPatient(t);
  const input = { patientId: "p-0001", veterinarianId: "vet-a", assignedVeterinarian: "Dr Synthetic", reasonForVisit: "review retry" };
  const retried = await race(t, dir, [{ requestId: "c3r-retry-1", actorId: "vet-1", input }, { requestId: "c3r-retry-1", actorId: "vet-1", input }]);
  assert.ok(retried.every((r) => r.record), JSON.stringify(retried));
  assert.equal(new Set(retried.map((r) => r.record.id)).size, 1, "both attempts answer with the same committed visit");
  assert.deepEqual(retried.map((r) => r.replayed).sort(), [false, true], "one commit, one stored replay");

  const input2 = { ...input, patientId: "p-0002" };
  const conflicted = await race(t, dir, [{ requestId: "c3r-principal-1", actorId: "vet-1", input: input2 }, { requestId: "c3r-principal-1", actorId: "vet-2", input: input2 }]);
  assert.equal(conflicted.filter((r) => r.record).length, 1, JSON.stringify(conflicted));
  assert.deepEqual(conflicted.filter((r) => r.error).map((r) => r.error.status), [409]);

  const store = createStore({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json") });
  try {
    const visits = await store.listVisits();
    assert.equal(visits.filter((v) => v.patientId === "p-0001" && v.status !== "closed").length, 1);
    assert.equal(visits.filter((v) => v.patientId === "p-0002" && v.status !== "closed").length, 1);
    const events = await store.listAuditEvents({ limit: 1000 });
    assert.equal(events.filter((e) => e.requestId === "c3r-retry-1").length, 1, "exactly one committed event for the retried request");
    assert.equal(events.filter((e) => e.requestId === "c3r-principal-1").length, 1, "the conflicting principal committed nothing");
  } finally {
    await store.close();
  }
});

// ---- #18 isolated restore cannot be redirected into clinic state through a symlink ----
test("C3R #18 integration (real filesystem): a restore destination that resolves into the clinic data directory through a symlink is refused before any read", async (t) => {
  const { symlink } = await import("node:fs/promises");
  const { restoreArchive } = await import("../lib/archive/restore.js");
  const dataDir = await tempDir(t, "vet-c3r-data-");
  const outside = await tempDir(t, "vet-c3r-out-");
  await mkdir(path.join(dataDir, "empty-subdir"));
  const linked = path.join(outside, "restore-here");
  await symlink(path.join(dataDir, "empty-subdir"), linked);
  const untouchedOperator = new Proxy({}, { get: () => { throw new Error("the archive must not be read for a forbidden destination"); } });
  for (const destination of [linked, path.join(linked, "nested")]) {
    await assert.rejects(restoreArchive({ operator: untouchedOperator, policy: policy(), publicKeyPem: "unused", clinicId: "north", destination, forbiddenPaths: [dataDir] }),
      { code: "RESTORE_DESTINATION_FORBIDDEN" }, destination);
  }
  assert.deepEqual(readdirSync(path.join(dataDir, "empty-subdir")), []);
});

// ---- #21 the canonical-revision source obeys the same per-source row cap as files ----
test("C3R #21 integration (real SQLite): canonical legacy revisions over the per-source row cap refuse the run before any write", async (t) => {
  const dir = await tempDir(t, "vet-c3r-cap-");
  await mkdir(path.join(dir, "backups"));
  await writeFile(path.join(dir, "patients.json"), JSON.stringify([{ id: "p-0001", name: "Cap Cat", species: "cat" }]));
  await writeFile(path.join(dir, "visits.json"), "[]");
  await writeFile(path.join(dir, "backups", "changes.jsonl"), [1, 2, 3].map((n) => JSON.stringify({
    id: `cap0000${n}`, at: `2026-01-1${n}T08:00:00.000Z`, source: "ui", actor: staff, type: "patient", recordId: "p-0001", before: null, after: { id: "p-0001" },
  })).join("\n") + "\n");
  await importLegacyFixture(dir); // #209: the cutover is the explicit one-time import
  const store = createStore({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json") });
  try {
    await store.bindClinic("north");
    // Only the canonical revisions remain as a source: the cutover's file copies are moved off the volume.
    await rm(path.join(dir, "backups"), { recursive: true, force: true });
    const before = (await store.listAuditEvents({ limit: 1000 })).length;
    for (const mode of ["dry-run", "apply"]) {
      const report = await runLegacyHistoryImport({ store, dataDir: dir, clinicId: "north", mode, limits: { maxRows: 2 } });
      assert.equal(report.status, "refused", mode);
      assert.equal(report.code, "SOURCE_TOO_MANY_ROWS", mode);
    }
    assert.equal((await store.listAuditEvents({ limit: 1000 })).length, before, "nothing was imported");
  } finally {
    await store.close();
  }
});
