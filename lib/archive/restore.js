// #18 isolated restore: fetches the archive with the separate operator identity, verifies everything FIRST, and
// only then writes a new, isolated node:sqlite store plus a JSON report. It refuses existing non-empty
// destinations and any location inside/around the clinic data or checkpoint directories, so it can never restore
// over running clinic state. Rebuilding the searchable history projection is a later, approved step.
import path from "node:path";
import { mkdir, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { canonicalJson } from "./canonical.js";
import { archiveError } from "./errors.js";
import { verifyArchive } from "./verify.js";

export const RESTORE_DB = "restored-audit.sqlite";
export const RESTORE_REPORT = "restore-report.json";

const overlaps = (a, b) => a === b || a.startsWith(`${b}${path.sep}`) || b.startsWith(`${a}${path.sep}`);

// Resolves symlinks in the longest existing prefix, so a link cannot redirect a restore into clinic state.
async function physical(location) {
  const absolute = path.resolve(location);
  const missing = [];
  let current = absolute;
  for (;;) {
    try {
      return path.join(await realpath(current), ...missing.reverse());
    } catch (error) {
      const parent = path.dirname(current);
      if (error.code !== "ENOENT" || parent === current) throw archiveError("RESTORE_DESTINATION_FORBIDDEN");
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

async function assertIsolated(destination, forbiddenPaths) {
  const target = path.resolve(destination);
  const real = await physical(target);
  for (const forbidden of forbiddenPaths.filter(Boolean)) {
    const forbiddenReal = await physical(forbidden);
    if (overlaps(target, path.resolve(forbidden)) || overlaps(real, forbiddenReal)) throw archiveError("RESTORE_DESTINATION_FORBIDDEN");
  }
  try {
    const info = await stat(target);
    if (!info.isDirectory() || (await readdir(target)).length) throw archiveError("RESTORE_DESTINATION_FORBIDDEN");
  } catch (error) {
    if (error.code !== "ENOENT") throw error.code === "RESTORE_DESTINATION_FORBIDDEN" ? error : archiveError("RESTORE_DESTINATION_FORBIDDEN");
  }
  return target;
}

export async function restoreArchive({ operator, policy, publicKeyPem, keyring, clinicId, destination, forbiddenPaths = [], now = Date.now() }) {
  const target = await assertIsolated(destination, forbiddenPaths);
  const report = await verifyArchive({ operator, policy, publicKeyPem, keyring, clinicId, includeManifests: true });
  if (!report.ok) {
    const error = archiveError("RESTORE_VERIFY_FAILED");
    error.problems = report.problems.map(({ code, archiveClass }) => ({ code, archiveClass }));
    throw error;
  }
  await mkdir(target, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(target, RESTORE_DB));
  const byClass = {};
  const retainedCounts = {};
  let unboundLegacyCount = 0;
  try {
    db.exec(`PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL;
      CREATE TABLE restore_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE archived_events (
        sequence INTEGER PRIMARY KEY, event_id TEXT NOT NULL UNIQUE, archive_class TEXT NOT NULL, event_hash TEXT NOT NULL,
        chain_hash TEXT NOT NULL, batch_key TEXT NOT NULL, version_id TEXT NOT NULL, clinic_provenance TEXT NOT NULL, record TEXT NOT NULL);
      CREATE TABLE archived_retained_rows (
        archive_class TEXT NOT NULL, table_name TEXT NOT NULL, sequence INTEGER NOT NULL, record_id TEXT NOT NULL, record_hash TEXT NOT NULL,
        chain_hash TEXT NOT NULL, batch_key TEXT NOT NULL, version_id TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY (archive_class, sequence));`);
    const batchOf = new Map();
    for (const batch of report.batches) for (let s = batch.firstSequence; s <= batch.lastSequence; s += 1) batchOf.set(s, batch);
    const insert = db.prepare("INSERT INTO archived_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const meta = db.prepare("INSERT INTO restore_meta VALUES (?, ?)");
    db.exec("BEGIN IMMEDIATE");
    for (const entry of report.events) {
      const batch = batchOf.get(entry.sequence);
      insert.run(entry.sequence, entry.eventId, entry.archiveClass, entry.eventHash, entry.chainHash, batch.key, batch.versionId, entry.record.clinicProvenance, canonicalJson(entry.record));
      if (entry.record.clinicProvenance === "unbound_legacy") unboundLegacyCount += 1;
      byClass[entry.archiveClass] = (byClass[entry.archiveClass] ?? 0) + 1;
    }
    // #53 retained-table rows (agent messages, controlled-substance log), each in its own verified class.
    const insertRow = db.prepare("INSERT INTO archived_retained_rows VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const [archiveClass, lane] of Object.entries(report.retained ?? {})) {
      const rowBatch = new Map();
      for (const batch of lane.batches) for (let s = batch.firstSequence; s <= batch.lastSequence; s += 1) rowBatch.set(s, batch);
      for (const entry of lane.events ?? []) {
        const batch = rowBatch.get(entry.sequence);
        insertRow.run(archiveClass, lane.table, entry.sequence, entry.eventId, entry.eventHash, entry.chainHash, batch.key, batch.versionId, canonicalJson(entry.record));
      }
      retainedCounts[archiveClass] = (lane.events ?? []).length;
    }
    for (const [key, value] of Object.entries({ clinicId, policyVersion: policy.policyVersion, restoredAt: new Date(now).toISOString(), integrity: "verified" })) meta.run(key, value);
    db.exec("COMMIT");
    const { count } = db.prepare("SELECT count(*) AS count FROM archived_events").get();
    if (count !== report.eventCount) throw archiveError("RESTORE_VERIFY_FAILED");
    for (const [archiveClass, lane] of Object.entries(report.retained ?? {})) {
      const { n } = db.prepare("SELECT count(*) AS n FROM archived_retained_rows WHERE archive_class = ?").get(archiveClass);
      if (n !== lane.rowCount) throw archiveError("RESTORE_VERIFY_FAILED");
    }
  } finally {
    db.close();
  }
  const output = {
    format: "vetscribe.audit-archive.restore", formatVersion: 1, clinicId, policyVersion: policy.policyVersion, restoredAt: new Date(now).toISOString(),
    integrity: "verified", eventCount: report.eventCount, firstSequence: report.firstSequence, lastSequence: report.lastSequence,
    classes: byClass, unboundLegacyCount, batches: report.batches, eventIds: report.eventIds, problems: [],
    retained: retainedCounts,
    retainedBatches: Object.fromEntries(Object.entries(report.retained ?? {}).map(([archiveClass, lane]) => [archiveClass, lane.batches])),
    limitations: [
      "Isolated verified copy only; the searchable clinic history projection is not rebuilt.",
      "Retained-table rows (agent messages, controlled-substance log) are in archived_retained_rows, one verified class per table.",
      "Events committed before the volume was bound keep clinicId null with clinicProvenance unbound_legacy; no clinic is inferred.",
      "Authenticity relies on the configured Ed25519 public key and provider Object Lock; see docs/devops/archive-runbook.md.",
    ],
  };
  await writeFile(path.join(target, RESTORE_REPORT), `${JSON.stringify(output, null, 2)}\n`, { mode: 0o600 });
  return { ok: true, destination: target, eventCount: output.eventCount, firstSequence: output.firstSequence, lastSequence: output.lastSequence, classes: byClass, retained: retainedCounts, problems: [], eventIds: output.eventIds };
}
