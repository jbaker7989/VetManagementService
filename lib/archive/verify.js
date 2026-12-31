// #18 version-aware archive verification with the read-only operator identity. For every policy class it checks
// the bucket lock/versioning configuration, enumerates ALL versions and delete markers under the clinic prefix,
// reads the ORIGINAL (oldest) version of each deterministic key, and verifies retention, manifest format,
// signature, batch hash, per-event hashes, per-class chain and batch index continuity, then global sequence
// coverage and eventId uniqueness across classes. Extra versions and delete markers are reported, never trusted.
import { verifyManifest, verifyCoverage, KEY_PATTERN, GENESIS } from "./batch.js";
import { sha256 } from "./canonical.js";
import { assertRoleTransport, MAX_OBJECT_BYTES } from "./port.js";
import { RETAINED_MANIFEST_FORMAT, retainedRecordProblems } from "./retainedRecords.js";
import { RETAINED_GENESIS_HASH, retainedClassEntry } from "../storage/retainedTables.js";
import { agentMessageHash } from "../agentMessages.js";

// #53 the agent_messages row hash (lib/agentMessages.js) re-computed from an archived row; other retained tables
// are checked for prev_hash -> hash continuity only (their own hash format belongs to the table's owner).
export function sourceRowHash(table, row) {
  if (table !== "agent_messages") return null;
  try {
    return agentMessageHash(row.prev_hash, {
      messageId: row.message_id, conversationId: row.conversation_id, runId: row.run_id, fromAgent: row.from_agent, toAgent: row.to_agent,
      kind: row.kind, content: row.content, initiator: JSON.parse(row.initiator), createdAt: row.created_at, eventId: row.event_id,
      parentMessageId: row.parent_message_id ?? null, depth: row.depth ?? null, // #56: absent on records archived before hops
    });
  } catch {
    return "unparseable";
  }
}

const DAY_MS = 86400000;
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;

const byVersionAge = (a, b) => (Date.parse(a.lastModified ?? 0) - Date.parse(b.lastModified ?? 0)) || String(a.versionId).localeCompare(String(b.versionId));

export async function verifyArchive({ operator, policy, publicKeyPem, keyring, clinicId, expectedFirstSequence = 1, includeManifests = false }) {
  assertRoleTransport(operator, "operator");
  const problems = [];
  const accepted = [];
  const batches = [];
  // #53 retained-table classes: their own manifest format and record rules, per-class coverage (their sequence is
  // the table's seq, independent of audit sequences) and the table's own hash chain. Audit coverage is unchanged.
  const retained = {};
  for (const [archiveClass, classPolicy] of Object.entries(policy.classes)) {
    const add = (code, extra = {}) => problems.push({ code, archiveClass, ...extra });
    const retainedEntry = retainedClassEntry(archiveClass);
    const lane = retainedEntry ? { table: retainedEntry.table, accepted: [], batches: [], lastRowHash: null } : null;
    if (lane) retained[archiveClass] = lane;
    const manifestRules = lane
      ? { format: RETAINED_MANIFEST_FORMAT, checkRecord: (record) => retainedRecordProblems(record, { clinicId, table: lane.table }) }
      : {};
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
        if (lane) lane.lastRowHash = null;
        continue;
      }
      const created = Date.parse(entry.original.lastModified ?? "");
      const until = Date.parse(read.retention?.retainUntil ?? "");
      if (!read.retention || read.retention.mode !== classPolicy.retention.mode || !Number.isFinite(until)) add("retention_missing", { key: entry.key });
      else if (Number.isFinite(created) && until + CLOCK_TOLERANCE_MS < created + classPolicy.retention.days * DAY_MS) add("retention_weaker", { key: entry.key });
      const result = verifyManifest(read.body, { publicKeyPem, keyring, clinicId, archiveClass, expectedPreviousBatchHash: previousHash, expectedBatchIndex: entry.batchIndex, ...manifestRules });
      if (!result.manifest) { add("manifest_unreadable", { key: entry.key }); if (lane) lane.lastRowHash = null; continue; }
      for (const code of result.errors) add(code, { key: entry.key });
      if (lane) {
        for (const { record } of result.manifest.events) {
          const row = record?.row;
          if (!row || typeof row !== "object") { lane.lastRowHash = null; continue; }
          // The first row links to the genesis value; every later row to the previous archived row (across batches).
          // After an unreadable batch the previous row is unknown (null) and that batch was already reported.
          const expected = record.sequence === 1 ? RETAINED_GENESIS_HASH : lane.lastRowHash;
          if (expected !== null && row.prev_hash !== expected) add("source_chain_mismatch", { key: entry.key, sequence: record.sequence });
          const recomputed = sourceRowHash(lane.table, row);
          if (recomputed !== null && recomputed !== row.hash) add("source_hash_mismatch", { key: entry.key, sequence: record.sequence });
          lane.lastRowHash = typeof row.hash === "string" ? row.hash : null;
        }
      }
      if (result.manifest.firstSequence !== entry.first || result.manifest.lastSequence !== entry.last) add("key_mismatch", { key: entry.key });
      // Chain continues from the manifest's own hash so one bad batch is reported once, not for every later batch.
      previousHash = result.manifest.batchHash;
      expectedIndex = entry.batchIndex + 1;
      if (!result.errors.length) {
        (lane ? lane.accepted : accepted).push(result.manifest);
        (lane ? lane.batches : batches).push({
          archiveClass, key: entry.key, versionId: entry.original.versionId, batchIndex: entry.batchIndex, firstSequence: entry.first, lastSequence: entry.last,
          eventCount: result.manifest.eventCount, batchHash: result.manifest.batchHash, sha256: sha256(read.body),
        });
      }
    }
  }
  const retainedReport = {};
  for (const [archiveClass, lane] of Object.entries(retained)) {
    const classCoverage = verifyCoverage(lane.accepted, { expectedFirstSequence: 1 });
    for (const gap of classCoverage.gaps) problems.push({ code: "sequence_gap", archiveClass, from: gap.from, to: gap.to });
    for (const duplicate of classCoverage.duplicates) problems.push({ code: "duplicate_event", archiveClass, eventId: duplicate });
    retainedReport[archiveClass] = {
      table: lane.table, rowCount: classCoverage.eventCount, firstSequence: classCoverage.firstSequence, lastSequence: classCoverage.lastSequence,
      gaps: classCoverage.gaps, batches: lane.batches.sort((a, b) => a.firstSequence - b.firstSequence),
    };
    if (includeManifests) {
      const rows = lane.accepted.flatMap((manifest) => manifest.events).sort((a, b) => a.sequence - b.sequence);
      Object.defineProperty(retainedReport[archiveClass], "events", { value: rows, enumerable: false });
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
    retained: retainedReport,
  };
  if (includeManifests) Object.defineProperty(report, "events", { value: events, enumerable: false });
  return report;
}
