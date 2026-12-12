// #18 version-aware archive verification with the read-only operator identity. For every policy class it checks
// the bucket lock/versioning configuration, enumerates ALL versions and delete markers under the clinic prefix,
// reads the ORIGINAL (oldest) version of each deterministic key, and verifies retention, manifest format,
// signature, batch hash, per-event hashes, per-class chain and batch index continuity, then global sequence
// coverage and eventId uniqueness across classes. Extra versions and delete markers are reported, never trusted.
import { verifyManifest, verifyCoverage, KEY_PATTERN, GENESIS } from "./batch.js";
import { sha256 } from "./canonical.js";
import { assertRoleTransport, MAX_OBJECT_BYTES } from "./port.js";

const DAY_MS = 86400000;
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;

const byVersionAge = (a, b) => (Date.parse(a.lastModified ?? 0) - Date.parse(b.lastModified ?? 0)) || String(a.versionId).localeCompare(String(b.versionId));

export async function verifyArchive({ operator, policy, publicKeyPem, clinicId, expectedFirstSequence = 1, includeManifests = false }) {
  assertRoleTransport(operator, "operator");
  const problems = [];
  const accepted = [];
  const batches = [];
  for (const [archiveClass, classPolicy] of Object.entries(policy.classes)) {
    const add = (code, extra = {}) => problems.push({ code, archiveClass, ...extra });
    try {
      const lock = await operator.verifyLock(archiveClass);
      if (!lock.enabled || lock.versioning !== "Enabled") add("lock_disabled");
      else if (lock.mode !== null && (lock.mode !== classPolicy.retention.mode || (lock.days ?? 0) < classPolicy.retention.days)) add("retention_weaker");
    } catch (error) {
      add(error.code === "ARCHIVE_DENIED" ? "access_denied" : "lock_unavailable");
    }
    const prefix = `${policy.target.prefix}/clinics/${clinicId}/${archiveClass}/batches/`;
    let inventory;
    try {
      inventory = await operator.listInventory(archiveClass, { prefix });
    } catch (error) {
      add(error.code === "ARCHIVE_DENIED" ? "access_denied" : "target_unavailable");
      continue;
    }
    for (const marker of inventory.deleteMarkers) add("delete_marker", { key: marker.key });
    const byKey = new Map();
    for (const version of inventory.versions) {
      if (!byKey.has(version.key)) byKey.set(version.key, []);
      byKey.get(version.key).push(version);
    }
    const entries = [];
    for (const [key, versions] of byKey) {
      const match = KEY_PATTERN.exec(key);
      if (!match || match.groups.clinicId !== clinicId || match.groups.archiveClass !== archiveClass || match.groups.prefix !== policy.target.prefix) {
        add("unexpected_object", { key });
        continue;
      }
      versions.sort(byVersionAge);
      if (versions.length > 1) add("extra_version", { key, count: versions.length });
      entries.push({ key, original: versions[0], batchIndex: Number(match.groups.batchIndex), first: Number(match.groups.first), last: Number(match.groups.last) });
    }
    entries.sort((a, b) => a.batchIndex - b.batchIndex);
    let expectedIndex = 0;
    let previousHash = GENESIS;
    for (const entry of entries) {
      if (entry.batchIndex !== expectedIndex) add(entry.batchIndex < expectedIndex ? "duplicate_batch" : "batch_gap", { key: entry.key, expectedBatchIndex: expectedIndex });
      // Size from the version inventory is checked before any read; the transport re-checks while streaming.
      if (Number.isFinite(entry.original.size) && entry.original.size > MAX_OBJECT_BYTES) {
        add("object_too_large", { key: entry.key });
        expectedIndex = entry.batchIndex + 1;
        continue;
      }
      let read;
      try {
        read = await operator.readVersion({ archiveClass, key: entry.key, versionId: entry.original.versionId });
      } catch (error) {
        const code = { ARCHIVE_DENIED: "access_denied", ARCHIVE_OBJECT_TOO_LARGE: "object_too_large" }[error.code] ?? "object_unreadable";
        add(code, { key: entry.key });
        continue;
      }
      const created = Date.parse(entry.original.lastModified ?? "");
      const until = Date.parse(read.retention?.retainUntil ?? "");
      if (!read.retention || read.retention.mode !== classPolicy.retention.mode || !Number.isFinite(until)) add("retention_missing", { key: entry.key });
      else if (Number.isFinite(created) && until + CLOCK_TOLERANCE_MS < created + classPolicy.retention.days * DAY_MS) add("retention_weaker", { key: entry.key });
      const result = verifyManifest(read.body, { publicKeyPem, clinicId, archiveClass, expectedPreviousBatchHash: previousHash, expectedBatchIndex: entry.batchIndex });
      if (!result.manifest) { add("manifest_unreadable", { key: entry.key }); continue; }
      for (const code of result.errors) add(code, { key: entry.key });
      if (result.manifest.firstSequence !== entry.first || result.manifest.lastSequence !== entry.last) add("key_mismatch", { key: entry.key });
      // Chain continues from the manifest's own hash so one bad batch is reported once, not for every later batch.
      previousHash = result.manifest.batchHash;
      expectedIndex = entry.batchIndex + 1;
      if (!result.errors.length) {
        accepted.push(result.manifest);
        batches.push({
          archiveClass, key: entry.key, versionId: entry.original.versionId, batchIndex: entry.batchIndex, firstSequence: entry.first, lastSequence: entry.last,
          eventCount: result.manifest.eventCount, batchHash: result.manifest.batchHash, sha256: sha256(read.body),
        });
      }
    }
  }
  const coverage = verifyCoverage(accepted, { expectedFirstSequence });
  for (const gap of coverage.gaps) problems.push({ code: "sequence_gap", from: gap.from, to: gap.to });
  for (const duplicate of coverage.duplicates) problems.push({ code: "duplicate_event", eventId: duplicate });
  const events = accepted.flatMap((manifest) => manifest.events.map((entry) => ({ ...entry, archiveClass: manifest.archiveClass })))
    .sort((a, b) => a.sequence - b.sequence);
  const report = {
    ok: problems.length === 0,
    clinicId,
    eventCount: coverage.eventCount,
    firstSequence: coverage.firstSequence,
    lastSequence: coverage.lastSequence,
    gaps: coverage.gaps,
    eventIds: events.map((entry) => entry.eventId),
    problems,
    batches: batches.sort((a, b) => a.firstSequence - b.firstSequence),
  };
  if (includeManifests) Object.defineProperty(report, "events", { value: events, enumerable: false });
  return report;
}
