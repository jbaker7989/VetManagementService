// Strict reader for pre-#15 JSON storage (patients.json, visits.json, backups/changes*.jsonl).
// Legacy files are migration INPUT only. Everything is validated in full before the authority
// accepts any of it: malformed or ambiguous data fails closed and is never treated as an empty clinic.

import crypto from "node:crypto";
import { constants as osConstants } from "node:os";
import path from "node:path";
import { createReadStream, promises as fs } from "node:fs";
import { LegacyImportRefusal } from "../legacyJsonImport.js";
import { validateStoredCollection } from "../storedRecords.js";
import { StorageError } from "./errors.js";

// Validator messages are generic (collection or record kind only, never values), so they are kept as the message.
// #294: a refusal never carries a cause. The JSON parser's message quotes source text (patient values), and any
// caller that logs the cause, or Node printing an uncaught error, would print it. At most the parser's position is
// kept, as `position`: the fixed source file name plus numbers.
const legacyInvalid = (message, position) => {
  const error = new StorageError(message, { code: "LEGACY_INVALID", status: 503 });
  if (position) error.position = position;
  return error;
};

// V8 ends a positioned JSON.parse message with " in JSON at position N (line L column C)". Only that anchored suffix is
// read, and only its offset, so text quoted from the source (the other message form, which has no position) is never
// taken as one. Line and column are computed from the parsed text (1-based, as V8 reports them).
const JSON_POSITION = / in JSON at position (\d+)(?: \(line \d+ column \d+\))?$/;
function parsePosition(file, error, text) {
  const match = JSON_POSITION.exec(typeof error?.message === "string" ? error.message : "");
  const offset = match ? Number(match[1]) : NaN;
  if (!Number.isSafeInteger(offset) || offset > text.length) return { file };
  const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
  let line = 1;
  for (let index = text.indexOf("\n"); index !== -1 && index < offset; index = text.indexOf("\n", index + 1)) line += 1;
  return { file, offset, line, column: offset - lineStart + 1 };
}

async function readOptional(file) {
  try {
    return await fs.readFile(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function parseCollection(name, bytes) {
  if (bytes === null) return [];
  const text = bytes.toString("utf8");
  let records;
  try {
    records = JSON.parse(text);
  } catch (error) {
    throw legacyInvalid(`Invalid ${name} collection`, parsePosition(`${name}.json`, error, text));
  }
  try {
    validateStoredCollection(name, records);
  } catch (error) {
    throw legacyInvalid(error.message);
  }
  // The authority keys records by id, so an ambiguous duplicate can never be imported (#23 also rejects it).
  if (new Set(records.map(({ id }) => id)).size !== records.length) throw legacyInvalid(`Invalid ${name} collection`);
  return records;
}

// `file` is the change log's fixed name (changes.1.jsonl or changes.jsonl); a refusal keeps it and the 1-based line.
export function parseChanges(bytes, file = "changes.jsonl") {
  if (bytes === null) return [];
  const entries = [];
  bytes.toString("utf8").split("\n").forEach((line, index) => {
    if (!line.trim()) return;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      throw legacyInvalid("Invalid legacy change log", { file, line: index + 1 });
    }
    if (!plainObject(entry) || typeof entry.id !== "string" || !entry.id) throw legacyInvalid("Invalid legacy change log", { file, line: index + 1 });
    entries.push(entry);
  });
  return entries;
}

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

export async function readLegacyStorage({ patientsPath, visitsPath, backupDir }) {
  const sources = [
    ["patients.json", patientsPath],
    ["visits.json", visitsPath],
    ["changes.1.jsonl", path.join(backupDir, "changes.1.jsonl")],
    ["changes.jsonl", path.join(backupDir, "changes.jsonl")],
  ];
  const bytes = Object.fromEntries(await Promise.all(sources.map(async ([name, file]) => [name, await readOptional(file)])));
  const patients = parseCollection("patients", bytes["patients.json"]);
  const visits = parseCollection("visits", bytes["visits.json"]);
  const changes = [...parseChanges(bytes["changes.1.jsonl"], "changes.1.jsonl"), ...parseChanges(bytes["changes.jsonl"], "changes.jsonl")];
  // The validated bytes travel with each entry (not enumerable, so they never reach a log or the ledger): retention
  // writes exactly what was parsed and hashed, never a later read of the path (#209 provenance edge case).
  const files = sources.filter(([name]) => bytes[name] !== null).map(([name, file]) => Object.defineProperty(
    { name, file, sha256: sha256(bytes[name]), size: bytes[name].length }, "bytes", { value: bytes[name], enumerable: false }));
  return { patients, visits, changes, files };
}

const CLINIC_MARKER = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const markerInvalid = (cause) => new StorageError("Clinic storage unavailable", { code: "CLINIC_BINDING_INVALID", cause });

// #209: a legacy `.clinic-id` marker, read only by the explicit import. A regular file (never a symlink) holding one
// clinic identifier; absent means null. Startup never reads it.
async function readClinicMarker(file) {
  let stat;
  try {
    stat = await fs.lstat(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw markerInvalid(error);
  }
  if (!stat.isFile() || stat.isSymbolicLink()) throw markerInvalid();
  const value = (await fs.readFile(file, "utf8")).trim();
  if (!CLINIC_MARKER.test(value)) throw markerInvalid();
  return value;
}

// #209: an operator-named legacy data directory in the pre-#15 layout: patients.json, visits.json,
// backups/changes{.1,}.jsonl and .clinic-id. Everything is validated before the caller writes anything.
export async function readLegacySource(sourceDir) {
  const clinicId = await readClinicMarker(path.join(sourceDir, ".clinic-id"));
  const legacy = await readLegacyStorage({
    patientsPath: path.join(sourceDir, "patients.json"),
    visitsPath: path.join(sourceDir, "visits.json"),
    backupDir: path.join(sourceDir, "backups"),
  });
  return { ...legacy, clinicId };
}

const directoryAccessDenied = (code) => code === "EACCES" || code === "EPERM";
const directorySyncUnsupported = (code) => ["EISDIR", "EINVAL", "EBADF"].includes(code)
  || (process.platform === "win32" && directoryAccessDenied(code));

// Flushes directory entry changes where the platform supports opening and syncing a directory.
async function syncDirectory(directory) {
  let handle;
  try {
    handle = await fs.open(directory, "r");
    await handle.sync();
  } catch (error) {
    if (!directorySyncUnsupported(error.code)) throw error;
  } finally { await handle?.close().catch(() => {}); }
}

// A writable directory can still deny the read-only open needed for the final sync. Refuse before
// creating a staging directory in that case, so there is no directory entry to roll back and sync.
async function checkRetentionDirectory(directory) {
  try {
    const handle = await fs.open(directory, "r");
    await handle.close().catch(() => {});
  } catch (error) {
    if (directorySyncUnsupported(error.code)) return;
    if (directoryAccessDenied(error.code)) throw new LegacyImportRefusal("BACKUP_DIR_UNUSABLE");
    throw error;
  }
}

// Sync the parent after removing a published copy so a crash cannot undo the directory entry change.
// If an import error is already propagating, keep it and attach only closed cleanup metadata.
export async function cleanupLegacyRetention(directory, { phase = "renamed", primaryError } = {}) {
  try {
    await fs.rm(directory, { recursive: true, force: true });
    if (phase === "renamed") await syncDirectory(path.dirname(directory));
  } catch (error) {
    const code = typeof error?.code === "string" && Object.hasOwn(osConstants.errno, error.code) ? error.code : "UNKNOWN";
    const retentionCleanup = { phase, code };
    if (primaryError && typeof primaryError === "object") {
      try {
        Object.defineProperty(primaryError, "retentionCleanup", { value: retentionCleanup, enumerable: true, configurable: true, writable: true });
        return;
      } catch { /* An immutable primary error can still be retained as the cause. */ }
    }
    const failure = new StorageError("Legacy retention cleanup could not be confirmed", {
      code: "LEGACY_RETENTION_CLEANUP_FAILED",
      cause: primaryError,
    });
    failure.retentionCleanup = retentionCleanup;
    throw failure;
  }
}

// Writes the exact validated source bytes aside before the import commits, so the pre-cutover state stays
// recoverable, and checks each copy against the ledger's hash and size. A copy that cannot be verified fails the
// import before anything commits. Each attempt owns a staging directory it created exclusively (stamp plus a random
// numeric suffix). #250: copies are written, flushed and verified there, and only then is the directory renamed to
// `legacy-import-<stamp>-<suffix>` (the RETAINED_DIR name #21 discovery reads and the ledger names). A process killed
// mid-copy therefore leaves at most a hidden `.legacy-import-staging-*` directory that nothing discovers or reuses;
// on any copy error only this attempt's staging directory is removed, and on a failure after the rename (the final
// directory sync) the renamed directory is (#295). #293: sweepStaleStaging reports and removes the
// ones a killed attempt leaves.
export async function retainLegacySources(files, backupDir, stamp) {
  if (!files.length) return null;
  await fs.mkdir(backupDir, { recursive: true });
  await checkRetentionDirectory(backupDir);
  let staging;
  let suffix;
  for (let attempt = 0; !staging; attempt++) {
    suffix = `${stamp}-${crypto.randomInt(1e9).toString().padStart(9, "0")}`;
    const candidate = path.join(backupDir, `${STAGING_PREFIX}${suffix}`);
    try {
      await fs.mkdir(candidate, { mode: 0o700 });
      staging = candidate;
    } catch (error) {
      if (error.code !== "EEXIST" || attempt >= 8) throw error;
    }
  }
  const directory = path.join(backupDir, `legacy-import-${suffix}`);
  let renamed = false;
  try {
    for (const entry of files) {
      if (!Buffer.isBuffer(entry.bytes)) throw new StorageError("Legacy source bytes unavailable", { code: "LEGACY_INVALID", status: 503 });
      const target = path.join(staging, entry.name);
      const handle = await fs.open(target, "wx", 0o600);
      try {
        await handle.writeFile(entry.bytes);
        await handle.sync();
      } finally { await handle.close(); }
      const copy = await fs.readFile(target);
      if (copy.length !== entry.size || sha256(copy) !== entry.sha256) {
        throw new StorageError("Retained legacy copy does not match its source", { code: "LEGACY_RETAIN_MISMATCH", status: 503 });
      }
    }
    await syncDirectory(staging);
    // The suffix is unique to this attempt (its staging directory was created exclusively), so the final name is new.
    await fs.rename(staging, directory);
    renamed = true;
    await syncDirectory(backupDir);
  } catch (error) {
    // After the rename the attempt's copy is discoverable, so discard and sync that entry before propagating.
    await cleanupLegacyRetention(renamed ? directory : staging, { phase: renamed ? "renamed" : "staging", primaryError: error });
    throw error;
  }
  return directory;
}

// ---- #293 stale staging directories ----
// A staging directory left by a killed retention is stale once it is a real directory directly in the backup
// directory and its mtime (moved by each copy created in it) is at least STALE_STAGING_AGE_MS old. Retaining a legacy
// volume takes seconds, so an hour is far beyond any live retention, including one by a caller that does not take the
// import lock (an older build or a direct store.importLegacyJson call). ctime is not used: rename and chmod reset it.
export const STAGING_PREFIX = ".legacy-import-staging-";
export const STALE_STAGING_AGE_MS = 60 * 60 * 1000;

export function isStaleStaging(name, stat, { now = Date.now(), minAgeMs = STALE_STAGING_AGE_MS } = {}) {
  return name.startsWith(STAGING_PREFIX) && name.length > STAGING_PREFIX.length
    && !stat.isSymbolicLink() && stat.isDirectory() && now - stat.mtimeMs >= minAgeMs;
}

// Counts the stale staging directories in backupDir and, only when `remove` is set, removes them. The caller sets
// `remove` only while it holds the import lock and before it stages its own copies (scripts/migrate-legacy-json.js).
// A removal that fails is counted as found but not removed. A missing backup directory has nothing to check, and an
// entry gone by lstat is skipped. A scan denied access (#310) returns a closed status without removing entries.
// The result never contains names or paths.
export async function sweepStaleStaging(backupDir, { remove = false, now = Date.now(), minAgeMs = STALE_STAGING_AGE_MS } = {}) {
  const unchecked = { checked: false, reason: "unreadable" };
  let names;
  try {
    names = await fs.readdir(backupDir);
  } catch (error) {
    if (error.code === "ENOENT") return { found: 0, removed: 0, minAgeMs };
    if (directoryAccessDenied(error.code)) return unchecked;
    throw error;
  }
  const stale = [];
  for (const name of names) {
    if (!name.startsWith(STAGING_PREFIX)) continue;
    const directory = path.join(backupDir, name);
    let stat;
    try {
      stat = await fs.lstat(directory);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      if (directoryAccessDenied(error.code)) return unchecked;
      throw error;
    }
    if (isStaleStaging(name, stat, { now, minAgeMs })) stale.push(directory);
  }
  let removed = 0;
  if (remove) {
    for (const directory of stale) {
      if (await fs.rm(directory, { recursive: true }).then(() => true, () => false)) removed += 1;
    }
  }
  return { found: stale.length, removed, minAgeMs };
}

const ageLabel = (ms) => ms % 3600000 === 0 ? `${ms / 3600000}h` : ms % 60000 === 0 ? `${ms / 60000}m` : `${Math.round(ms / 1000)}s`;

// The closed operator line for a sweep, or null when the scan completed and nothing was stale.
export function staleStagingReport(summary) {
  if (summary?.checked === false) return "legacy import: could not check for stale staging directories";
  if (!summary?.found) return null;
  const { found, removed, minAgeMs } = summary;
  const noun = (n) => `stale staging director${n === 1 ? "y" : "ies"} older than ${ageLabel(minAgeMs)}`;
  if (removed === found) return `legacy-json import: removed ${found} ${noun(found)}`;
  return `legacy-json import: found ${found} ${noun(found)} (removed ${removed}); delete the backup directory's ${STAGING_PREFIX}* entries once no import runs`;
}

// ---- #21 retained-history classification inputs ----
// The cutover above stays strict for clinical collections. Retained HISTORY files are read here as
// classification input for the admin import (lib/legacyHistoryImport.js): bad rows are counted and
// classified by the caller, never silently skipped, and whole-source limits refuse the run.

export class HistorySourceRefusal extends Error {
  constructor(code) {
    super(`Legacy history source refused (${code})`);
    this.name = "HistorySourceRefusal";
    this.code = code;
  }
}

const RETAINED_DIR = /^legacy-import-[0-9TZ.-]+$/;
const CHANGE_FILES = ["changes.1.jsonl", "changes.jsonl"];

async function isRegularFile(file) {
  try {
    const stat = await fs.lstat(file);
    return stat.isFile();
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

// Ordered retained sources: cutover copies (oldest first), then the current rotated change logs.
// Labels are relative and value-free; absolute paths are never reported.
export async function discoverRetainedHistorySources(backupDir) {
  let names;
  try {
    names = await fs.readdir(backupDir);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const sources = [];
  for (const directory of names.filter((name) => RETAINED_DIR.test(name)).sort()) {
    for (const name of CHANGE_FILES) {
      const file = path.join(backupDir, directory, name);
      if (await isRegularFile(file)) sources.push({ kind: "retained_change_log", label: `backups/${directory}/${name}`, file });
    }
  }
  for (const name of CHANGE_FILES) {
    const file = path.join(backupDir, name);
    if (await isRegularFile(file)) sources.push({ kind: "change_log", label: `backups/${name}`, file });
  }
  return sources;
}

// Streams one newline-delimited source, hashing exactly the bytes it classifies. onRow receives
// { line, text, terminated } or { line, code: "line_too_large", terminated }. Blank lines are not rows.
// Over maxBytes or maxRows refuses the whole source (no partial import).
export async function scanHistoryFile(file, { maxBytes, maxRows, maxLineBytes }, onRow) {
  const stat = await fs.stat(file);
  if (!stat.isFile()) throw new HistorySourceRefusal("SOURCE_UNREADABLE");
  if (stat.size > maxBytes) throw new HistorySourceRefusal("SOURCE_TOO_LARGE");
  const hash = crypto.createHash("sha256");
  let size = 0;
  let line = 0;
  let rows = 0;
  let parts = [];
  let partBytes = 0;
  let tooLong = false;
  const emit = (terminated) => {
    line += 1;
    const text = tooLong ? null : Buffer.concat(parts).toString("utf8");
    if (tooLong || text.trim()) {
      rows += 1;
      if (rows > maxRows) throw new HistorySourceRefusal("SOURCE_TOO_MANY_ROWS");
      onRow(tooLong ? { line, code: "line_too_large", terminated } : { line, text, terminated });
    }
    parts = [];
    partBytes = 0;
    tooLong = false;
  };
  for await (const chunk of createReadStream(file)) {
    size += chunk.length;
    if (size > maxBytes) throw new HistorySourceRefusal("SOURCE_TOO_LARGE");
    hash.update(chunk);
    let start = 0;
    for (;;) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      if (!tooLong && end > start) {
        if (partBytes + (end - start) > maxLineBytes) {
          tooLong = true;
          parts = [];
        } else {
          parts.push(chunk.subarray(start, end));
          partBytes += end - start;
        }
      }
      if (newline === -1) break;
      emit(true);
      start = newline + 1;
    }
  }
  if (partBytes > 0 || tooLong) emit(false);
  return { sha256: hash.digest("hex"), size, rows };
}

export async function hashFile(file) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
