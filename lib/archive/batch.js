// #18 batch planning, canonical manifests and verification. Pure functions: no I/O.
// Batches are bounded (events/bytes), class-homogeneous and cover contiguous source sequences.
// Manifest integrity: per-event hash, per-event chain seeded by the class's previous batch hash, a batch hash
// over the canonical manifest, and an Ed25519 signature over that hash. No wall-clock fields, so a replay of
// the same events produces byte-identical objects (safe append-if-absent retries).
import { canonicalJson, projectEvent, RECORD_FIELDS, sha256 } from "./canonical.js";
import { classify } from "./policy.js";
import { archiveError } from "./errors.js";
import { signatureProblem } from "./signing.js";

export const MANIFEST_FORMAT = "vetscribe.audit-archive.batch";
export const MANIFEST_FORMAT_VERSION = 2; // 2: records carry clinicProvenance and optional #21 provenance
export const GENESIS = "genesis";

const pad = (value, width) => String(value).padStart(width, "0");

export function batchKey({ prefix, clinicId, archiveClass, batchIndex, firstSequence, lastSequence }) {
  return `${prefix}/clinics/${clinicId}/${archiveClass}/batches/${pad(batchIndex, 12)}-${pad(firstSequence, 15)}-${pad(lastSequence, 15)}.json`;
}

export const KEY_PATTERN = /^(?<prefix>[a-z0-9][a-z0-9_-]{0,62})\/clinics\/(?<clinicId>[A-Za-z0-9_-]{1,64})\/(?<archiveClass>[a-z][a-z0-9_-]{0,31})\/batches\/(?<batchIndex>\d{12})-(?<first>\d{15})-(?<last>\d{15})\.json$/;

// Plans batches over committed events (ascending, contiguous). Stops at the first event that cannot be archived
// (unclassified, wrong clinic or invalid) and reports it: everything before it is still deliverable.
export function planBatches(events, { policy, clinicId }) {
  const batches = [];
  let current = null;
  let previous = null;
  let halted = null;
  for (const event of events) {
    if (previous !== null && event.sequence !== previous + 1) throw archiveError("ARCHIVE_SOURCE_GAP");
    previous = event.sequence;
    const archiveClass = typeof event.action === "string" ? classify(policy, event.action) : null;
    let record;
    try {
      record = projectEvent(event, { clinicId });
    } catch (error) {
      halted = { code: error.code === "ARCHIVE_CLINIC_MISMATCH" ? "ARCHIVE_CLINIC_MISMATCH" : "ARCHIVE_EVENT_INVALID", sequence: event.sequence };
      break;
    }
    if (!archiveClass) {
      halted = { code: "ARCHIVE_UNCLASSIFIED", sequence: event.sequence };
      break;
    }
    const size = Buffer.byteLength(canonicalJson(record), "utf8");
    if (!current || current.archiveClass !== archiveClass || current.records.length >= policy.batching.maxEvents ||
      current.bytes + size > policy.batching.maxBytes) {
      current = { archiveClass, records: [], bytes: 0 };
      batches.push(current);
    }
    current.records.push(record);
    current.bytes += size;
  }
  return { batches: batches.map(({ archiveClass, records }) => ({ archiveClass, records })), halted };
}

const chain = (previousHash, eventHash) => sha256(`${previousHash}:${eventHash}`);

// format: the manifest format string. Audit batches use MANIFEST_FORMAT (the default, unchanged bytes); #53
// retained-table batches use RETAINED_MANIFEST_FORMAT (lib/archive/retained.js) with the same chain and signature.
export function buildManifest({ clinicId, archiveClass, policyVersion, batchIndex, previousBatchHash, records, signer, format = MANIFEST_FORMAT }) {
  if (!records.length) throw new RangeError("A batch needs at least one event");
  let link = previousBatchHash;
  const events = records.map((record) => {
    const eventHash = sha256(canonicalJson(record));
    link = chain(link, eventHash);
    return { sequence: record.sequence, eventId: record.eventId, eventHash, chainHash: link, record };
  });
  const unsigned = {
    format, formatVersion: MANIFEST_FORMAT_VERSION, clinicId, archiveClass, policyVersion, batchIndex, previousBatchHash,
    firstSequence: records[0].sequence, lastSequence: records.at(-1).sequence, eventCount: records.length, events,
  };
  const batchHash = sha256(canonicalJson(unsigned));
  const manifest = { ...unsigned, batchHash, signature: signer.sign(batchHash) };
  const body = Buffer.from(`${canonicalJson(manifest)}\n`, "utf8");
  return { manifest, body, batchHash, sha256: sha256(body), firstSequence: unsigned.firstSequence, lastSequence: unsigned.lastSequence };
}

// The audit record rules: allowlisted fields and explicit clinic attribution.
export function auditRecordProblems(record, { clinicId }) {
  const problems = [];
  if (Object.keys(record).some((key) => !RECORD_FIELDS.includes(key))) problems.push("record_not_allowlisted");
  const attributed = (record.clinicId === clinicId && record.clinicProvenance === "bound") ||
    (record.clinicId === null && record.clinicProvenance === "unbound_legacy");
  if (!attributed) problems.push("clinic_mismatch");
  return problems;
}

// Returns { manifest|null, errors: [codes] }. Never throws on hostile input.
// format and checkRecord(record) -> [codes] default to the audit manifest rules (#53 passes the retained ones).
export function verifyManifest(body, {
  publicKeyPem, keyring, clinicId, archiveClass, expectedPreviousBatchHash, expectedBatchIndex, format = MANIFEST_FORMAT,
  checkRecord = (record) => auditRecordProblems(record, { clinicId }),
}) {
  const errors = new Set();
  let manifest;
  try {
    manifest = JSON.parse(Buffer.isBuffer(body) ? body.toString("utf8") : String(body));
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) || !Array.isArray(manifest.events)) throw new Error();
  } catch {
    return { manifest: null, errors: ["manifest_unreadable"] };
  }
  if (manifest.format !== format || manifest.formatVersion !== MANIFEST_FORMAT_VERSION) errors.add("manifest_format");
  if (manifest.clinicId !== clinicId) errors.add("clinic_mismatch");
  if (archiveClass !== undefined && manifest.archiveClass !== archiveClass) errors.add("class_mismatch");
  if (manifest.eventCount !== manifest.events.length || manifest.events.length === 0) errors.add("count_mismatch");
  let link = manifest.previousBatchHash;
  let previous = null;
  for (const entry of manifest.events) {
    const record = entry?.record;
    if (!record || typeof record !== "object" || Array.isArray(record)) { errors.add("event_hash_mismatch"); continue; }
    let problems;
    try { problems = checkRecord(record); } catch { problems = ["record_not_allowlisted"]; }
    for (const problem of problems) errors.add(problem);
    if (record.sequence !== entry.sequence || record.eventId !== entry.eventId) errors.add("event_identity_mismatch");
    const eventHash = sha256(canonicalJson(record));
    if (eventHash !== entry.eventHash) errors.add("event_hash_mismatch");
    link = chain(link, eventHash);
    if (link !== entry.chainHash) errors.add("chain_mismatch");
    if (!Number.isSafeInteger(entry.sequence) || (previous !== null && entry.sequence !== previous + 1)) errors.add("sequence_order");
    previous = entry.sequence;
  }
  if (manifest.events.length && (manifest.firstSequence !== manifest.events[0]?.sequence || manifest.lastSequence !== manifest.events.at(-1)?.sequence)) {
    errors.add("sequence_order");
  }
  const { batchHash, signature, ...unsigned } = manifest;
  if (sha256(canonicalJson(unsigned)) !== batchHash) errors.add("batch_hash_mismatch");
  const problem = signatureProblem({ publicKeyPem, keyring }, String(batchHash), signature);
  if (problem) errors.add(problem);
  if (expectedPreviousBatchHash !== undefined && manifest.previousBatchHash !== expectedPreviousBatchHash) errors.add("previous_batch_mismatch");
  if (expectedBatchIndex !== undefined && manifest.batchIndex !== expectedBatchIndex) errors.add("batch_index_mismatch");
  return { manifest, errors: [...errors] };
}

// Global coverage across every class: contiguous sequences from expectedFirstSequence, no duplicate IDs/sequences.
export function verifyCoverage(manifests, { expectedFirstSequence = 1 } = {}) {
  const bySequence = new Map();
  const seenIds = new Map();
  const duplicates = new Set();
  for (const manifest of manifests) {
    for (const { sequence, eventId } of manifest.events) {
      seenIds.set(eventId, (seenIds.get(eventId) ?? 0) + 1);
      if (seenIds.get(eventId) > 1) duplicates.add(eventId);
      if (bySequence.has(sequence) && bySequence.get(sequence) !== eventId) duplicates.add(`sequence:${sequence}`);
      bySequence.set(sequence, eventId);
    }
  }
  const sequences = [...bySequence.keys()].sort((a, b) => a - b);
  const gaps = [];
  let expected = expectedFirstSequence;
  for (const sequence of sequences) {
    if (sequence > expected) gaps.push({ from: expected, to: sequence - 1 });
    expected = Math.max(expected, sequence + 1);
  }
  return {
    ok: gaps.length === 0 && duplicates.size === 0,
    eventCount: sequences.length,
    firstSequence: sequences[0] ?? null,
    lastSequence: sequences.at(-1) ?? null,
    gaps,
    duplicates: [...duplicates],
  };
}
