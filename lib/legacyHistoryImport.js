// #21 retained-history migration: inventory, dry-run and apply (admin CLI only; never HTTP).
//
// Sources, in precedence order (the first occurrence of a row identity wins within a run):
//   1. canonical legacy revisions in the authority (written by the #15 cutover)   canonical_revision
//   2. retained cutover copies backups/legacy-import-*/changes{.1,}.jsonl           retained_change_log
//   3. current backups/changes.1.jsonl and backups/changes.jsonl                    change_log
//   4. operator-supplied change logs (--change-log)                                  change_log
//   5. operator-supplied activity/audit exports (--activity-export)                  activity_export
// Every source row ends as exactly one of accepted, rejected (closed code) or duplicate (closed code).
// Apply writes bounded batches through store.importLegacyAuditBatch, then one reconciled run summary.
// Reports carry counts, codes, source hashes and line numbers only — never row content or paths.

import crypto from "node:crypto";
import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { LEGACY_DUPLICATE_CODES, LEGACY_REJECTION_CODES, MAX_IMPORT_SOURCES, buildImportedAuditEvent, isToken } from "./auditEvents.js";
import { activityContentHash, classifyActivityRow, classifyChangeRow, computeCoverage, reconcile } from "./legacyClassification.js";
import { HistorySourceRefusal, discoverRetainedHistorySources, hashFile, scanHistoryFile } from "./storage/legacyImport.js";
import { AUTHORITY_FILE } from "./storage/sqliteAuthority.js";

export const DEFAULT_LIMITS = Object.freeze({
  batchSize: 500, maxBatchSize: 5000, maxBytes: 64 * 1024 * 1024, maxRows: 250_000, maxLineBytes: 256 * 1024, maxRejectedRows: 1000,
});
export const MODES = Object.freeze(["inventory", "dry-run", "apply"]);
export const REFUSALS = Object.freeze({
  AUTHORITY_ABSENT: "The data volume has no clinic authority yet; start the clinic deployment once so it cuts over and binds, then retry. Nothing was written.",
  CLINIC_UNBOUND: "The data volume is not bound to a clinic; start the clinic deployment once so it binds, then retry.",
  CLINIC_MISMATCH: "--clinic-id does not match the clinic this data volume is bound to.",
  SOURCE_TOO_LARGE: "A source exceeds the byte limit; split it into smaller files or raise --max-bytes deliberately. Nothing was written.",
  SOURCE_TOO_MANY_ROWS: "A source exceeds the row limit; split it or raise --max-rows deliberately. Nothing was written.",
  SOURCE_UNREADABLE: "A source is not a readable regular file. Nothing was written.",
  SOURCE_CHANGED: "A source changed between inventory and apply; stop writers to it and run again. Nothing was written.",
  TOO_MANY_SOURCES: `At most ${MAX_IMPORT_SOURCES} sources can be reconciled in one run.`,
});
const CHANGE_KINDS = new Set(["canonical_revision", "retained_change_log", "change_log"]);

function validateLimits(limits = {}) {
  const merged = { ...DEFAULT_LIMITS, ...limits };
  const positive = (value, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value > 0 && value <= max;
  if (!positive(merged.batchSize, DEFAULT_LIMITS.maxBatchSize)) throw new Error(`Invalid batch size: use 1 to ${DEFAULT_LIMITS.maxBatchSize}`);
  for (const key of ["maxBytes", "maxRows", "maxLineBytes", "maxRejectedRows"]) if (!positive(merged[key])) throw new Error(`Invalid ${key} limit`);
  return merged;
}

const countCodes = (map, code) => { map[code] = (map[code] ?? 0) + 1; };
const nonZero = (map, vocabulary) => Object.fromEntries(vocabulary.filter((code) => map[code]).map((code) => [code, map[code]]));

async function knownEventIds(store) {
  const ids = new Set();
  let after = 0;
  for (;;) {
    const page = await store.listAuditEvents({ afterSequence: after, limit: 10000 });
    for (const event of page) ids.add(event.eventId);
    if (page.length < 10000) return ids;
    after = page.at(-1).sequence;
  }
}

function canonicalSource(revisions) {
  const lines = revisions.map(({ entry }) => `${JSON.stringify(entry)}\n`);
  const bytes = Buffer.from(lines.join(""), "utf8");
  return { sha256: crypto.createHash("sha256").update(bytes).digest("hex"), size: bytes.length };
}

export async function runLegacyHistoryImport({
  store, dataDir, clinicId, mode, changeLogs = [], activityExports = [], limits = {}, hooks = {}, includeCandidates = false,
}) {
  if (!MODES.includes(mode)) throw new Error("Unknown legacy history import mode");
  const lim = validateLimits(limits);
  const refused = (code) => ({ status: "refused", code, mode, message: REFUSALS[code] });
  // Opening the store on a volume without an authority performs the irreversible #15 cutover. Inventory and
  // dry-run promise to write nothing, and apply must run only against a volume the deployment already bound.
  if (!existsSync(path.join(dataDir, AUTHORITY_FILE))) return refused("AUTHORITY_ABSENT");

  const state = await store.readLegacyHistoryState();
  if (!state.clinicId) return refused("CLINIC_UNBOUND");
  if (clinicId !== state.clinicId) return refused("CLINIC_MISMATCH");
  const cutoff = state.cutoff;
  const evidence = new Set(state.cutoverSources.map((source) => source.sha256));
  const known = await knownEventIds(store);
  const importedAt = new Date().toISOString();
  const runId = `legacy-run-${importedAt.replace(/[^0-9]/g, "").slice(0, 14)}-${crypto.randomBytes(4).toString("hex")}`;

  const sources = [{ kind: "canonical_revision", label: "canonical-revisions" }];
  sources.push(...await discoverRetainedHistorySources(path.join(dataDir, "backups")));
  changeLogs.forEach((file, i) => sources.push({ kind: "change_log", label: `supplied-change-log-${i + 1}`, file }));
  activityExports.forEach((file, i) => sources.push({ kind: "activity_export", label: `supplied-activity-export-${i + 1}`, file }));
  if (sources.length > MAX_IMPORT_SOURCES) return refused("TOO_MANY_SOURCES");

  const seen = new Map(); // rowKey -> payloadHash, within this run
  const candidates = [];
  const rejections = {};
  const duplicates = {};
  const rejectedRows = [];
  let rejectedRowsTruncated = false;

  const stats = sources.map((source) => ({
    kind: source.kind, label: source.label, sha256: null, size: 0, rowCount: 0, acceptedCount: 0, rejectedCount: 0, duplicateCount: 0,
    unverifiedCount: 0, ambiguousCount: 0, first: null, last: null,
  }));
  const widen = (stat, time) => {
    if (!time) return;
    if (!stat.first || time < stat.first) stat.first = time;
    if (!stat.last || time > stat.last) stat.last = time;
  };
  const rejectRow = (stat, line, code) => {
    stat.rejectedCount += 1;
    countCodes(rejections, code);
    if (rejectedRows.length < lim.maxRejectedRows) rejectedRows.push({ label: stat.label, line, code });
    else rejectedRowsTruncated = true;
  };
  const duplicateRow = (stat, code) => { stat.duplicateCount += 1; countCodes(duplicates, code); };

  function classify(index, stat, ctx, parsed, line) {
    const result = CHANGE_KINDS.has(stat.kind) ? classifyChangeRow(parsed, ctx) : classifyActivityRow(parsed, ctx);
    if (result.status === "rejected") return rejectRow(stat, line, result.code);
    if (result.status === "duplicate") return duplicateRow(stat, result.code);
    const prior = seen.get(result.rowKey);
    if (prior !== undefined) {
      if (prior !== result.payloadHash) return rejectRow(stat, line, "id_collision");
      widen(stat, result.time);
      return duplicateRow(stat, "in_run_duplicate");
    }
    seen.set(result.rowKey, result.payloadHash);
    widen(stat, result.time);
    if (result.unverified) stat.unverifiedCount += 1;
    if (result.ambiguous) stat.ambiguousCount += 1;
    candidates.push({ index, line, time: result.time, unverified: result.unverified, ambiguous: result.ambiguous,
      row: { rowKey: result.rowKey, payloadHash: result.payloadHash, event: result.event } });
    return undefined;
  }

  try {
    for (const [index, source] of sources.entries()) {
      const stat = stats[index];
      const base = { clinicId, cutoff, sourceKind: source.kind, batchId: runId, importedAt, knownEventIds: known };
      if (source.kind === "canonical_revision") {
        // The authority's canonical revisions are a source like any file: the same per-source caps apply.
        if (state.legacyRevisions.length > lim.maxRows) return refused("SOURCE_TOO_MANY_ROWS");
        Object.assign(stat, canonicalSource(state.legacyRevisions));
        if (stat.size > lim.maxBytes) return refused("SOURCE_TOO_LARGE");
        const sourceRef = `sha256:${stat.sha256}`;
        for (const { seq, entry } of state.legacyRevisions) {
          stat.rowCount += 1;
          classify(index, stat, { ...base, sourceRef, rowRef: `R${seq}`, identityEvidence: true }, entry, seq);
        }
        continue;
      }
      // Identity evidence and sourceRef need the hash before rows are classified, hence a pre-hash; the
      // streamed hash must equal it, so classified rows are exactly the hashed bytes.
      const preHash = await hashFile(source.file);
      const identityEvidence = source.kind !== "activity_export" && evidence.has(preHash);
      const sourceRef = `sha256:${preHash}`;
      const occurrences = new Map();
      const scanned = await scanHistoryFile(source.file, lim, ({ line, text, code, terminated }) => {
        stat.rowCount += 1;
        if (code) return rejectRow(stat, line, code);
        let parsed;
        try { parsed = JSON.parse(text); } catch { return rejectRow(stat, line, terminated ? "malformed_json" : "truncated_tail"); }
        let occurrence = 0;
        if (source.kind === "activity_export") {
          const hash = activityContentHash(parsed);
          occurrence = occurrences.get(hash) ?? 0;
          occurrences.set(hash, occurrence + 1);
        }
        return classify(index, stat, { ...base, sourceRef, rowRef: `L${line}`, identityEvidence, occurrence }, parsed, line);
      });
      if (scanned.sha256 !== preHash) return refused("SOURCE_CHANGED");
      Object.assign(stat, { sha256: scanned.sha256, size: scanned.size });
    }
  } catch (error) {
    if (error instanceof HistorySourceRefusal) return refused(error.code);
    throw error;
  }

  const applyOutcome = (candidate, outcome) => {
    const stat = stats[candidate.index];
    if (outcome.code === null || outcome.accepted) stat.acceptedCount += 1;
    else if (outcome.duplicate) duplicateRow(stat, outcome.code);
    else rejectRow(stat, candidate.line, outcome.code);
  };

  let summaryEventId;
  if (mode === "apply") {
    await hooks.beforeApply?.();
    for (const source of sources) {
      if (source.file && await hashFile(source.file) !== stats[sources.indexOf(source)].sha256) return refused("SOURCE_CHANGED");
    }
    for (let start = 0, batch = 1; start < candidates.length; start += lim.batchSize, batch += 1) {
      const slice = candidates.slice(start, start + lim.batchSize);
      const result = await store.importLegacyAuditBatch({ runId, batchId: `${runId}-b${batch}`, rows: slice.map((c) => c.row) });
      const byKey = new Map([
        ...result.accepted.map((rowKey) => [rowKey, { accepted: true }]),
        ...result.duplicates.map(({ rowKey, code }) => [rowKey, { duplicate: true, code }]),
        ...result.rejected.map(({ rowKey, code }) => [rowKey, { code }]),
      ]);
      for (const candidate of slice) applyOutcome(candidate, byKey.get(candidate.row.rowKey));
      await hooks.onBatchCommitted?.(batch, slice.length);
    }
  } else if (candidates.length) {
    for (let start = 0; start < candidates.length; start += lim.maxBatchSize) {
      const slice = candidates.slice(start, start + lim.maxBatchSize);
      const preview = await store.previewLegacyImportRows(slice.map((c) => c.row));
      preview.forEach((outcome, i) => applyOutcome(slice[i], outcome));
    }
  }

  const sum = (key) => stats.reduce((total, stat) => total + stat[key], 0);
  for (const stat of stats) reconcile({ total: stat.rowCount, accepted: stat.acceptedCount, rejected: stat.rejectedCount, duplicate: stat.duplicateCount });
  const totals = reconcile({ total: sum("rowCount"), accepted: sum("acceptedCount"), rejected: sum("rejectedCount"), duplicate: sum("duplicateCount") });
  const coverage = computeCoverage({
    cutoff,
    sources: stats.map((stat) => ({ ...stat, sourceKind: stat.kind, sourceRef: `sha256:${stat.sha256}` })),
  });
  const rejectionCounts = nonZero(rejections, LEGACY_REJECTION_CODES);
  const duplicateCounts = nonZero(duplicates, LEGACY_DUPLICATE_CODES);

  if (mode === "apply") {
    const summary = buildImportedAuditEvent({
      eventId: crypto.randomUUID(), timestamp: importedAt, clinicId,
      actor: { type: "system", id: "legacy-history-import", clinicId, role: "service" },
      action: "storage.legacy_import", target: { type: "storage", id: runId }, outcome: "success",
      metadata: { totalCount: totals.total, acceptedCount: totals.accepted, rejectedCount: totals.rejected, duplicateCount: totals.duplicate, sourceCount: stats.length, source: "migration" },
      provenance: {
        kind: "legacy_import_run", batchId: runId, importedAt, coverageCutoff: cutoff ?? null, comprehensiveSince: cutoff ?? null,
        sources: coverage.sources, gaps: coverage.gaps, uncertainty: coverage.uncertainty, rejections: rejectionCounts, duplicates: duplicateCounts,
      },
    });
    const result = await store.importLegacyAuditBatch({ runId, batchId: `${runId}-summary`, rows: [], summary });
    summaryEventId = result.summaryEvent.eventId;
  }

  return {
    status: "ok", mode, runId, clinicId, coverageCutoff: cutoff ?? null,
    sources: stats.map(({ kind, label, sha256, size, rowCount, acceptedCount, rejectedCount, duplicateCount, first, last }) => ({
      kind, label, sha256, size, rowCount, acceptedCount, rejectedCount, duplicateCount, first, last,
    })),
    totals, rejections: rejectionCounts, duplicates: duplicateCounts, rejectedRows, rejectedRowsTruncated, coverage,
    ...(summaryEventId ? { summaryEventId } : {}),
    ...(includeCandidates ? { candidates: candidates.map((c) => c.row) } : {}),
  };
}

// R-3 operator check: which stored records have IDs an audit target/scope cannot name. Reports counts
// and 1-based positions only. It never opens (and so never cuts over) a volume without an authority.
const AUDIT_REFERENCE_ID = (value) => isToken(value);
function positionsOf(records) {
  const positions = [];
  records.forEach((record, i) => {
    if (!record || typeof record !== "object" || !AUDIT_REFERENCE_ID(record.id)) positions.push(i + 1);
  });
  return { count: positions.length, positions };
}

export async function checkStoredIdentifiers({ store, dataDir }) {
  if (!existsSync(path.join(dataDir, AUTHORITY_FILE))) {
    const collections = {};
    for (const [name, file] of [["patients", "patients.json"], ["visits", "visits.json"]]) {
      let records = [];
      try { records = JSON.parse(await fs.readFile(path.join(dataDir, file), "utf8")); } catch (error) {
        if (error.code === "ENOENT") records = [];
        else { collections[name] = { count: null, positions: [], unreadable: true }; continue; }
      }
      collections[name] = Array.isArray(records) ? positionsOf(records) : { count: null, positions: [], unreadable: true };
    }
    return { authority: "not_created", collections };
  }
  const { patients, visits } = await store.readState();
  return { authority: "present", collections: { patients: positionsOf(patients), visits: positionsOf(visits) } };
}
