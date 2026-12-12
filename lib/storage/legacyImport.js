// Strict reader for pre-#15 JSON storage (patients.json, visits.json, backups/changes*.jsonl).
// Legacy files are migration INPUT only. Everything is validated in full before the authority
// accepts any of it: malformed or ambiguous data fails closed and is never treated as an empty clinic.

import crypto from "node:crypto";
import path from "node:path";
import { createReadStream, promises as fs } from "node:fs";
import { validateStoredCollection } from "../storedRecords.js";
import { StorageError } from "./errors.js";

// Validator messages are generic (collection or record kind only, never values), so they are kept.
const legacyInvalid = (message, cause) => new StorageError(message, { code: "LEGACY_INVALID", status: 503, cause });

async function readOptional(file) {
  try {
    return await fs.readFile(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function parseCollection(name, bytes) {
  if (bytes === null) return [];
  let records;
  try {
    records = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw legacyInvalid(`Invalid ${name} collection`, error);
  }
  try {
    validateStoredCollection(name, records);
  } catch (error) {
    throw legacyInvalid(error.message, error);
  }
  // The authority keys records by id, so an ambiguous duplicate can never be imported (#23 also rejects it).
  if (new Set(records.map(({ id }) => id)).size !== records.length) throw legacyInvalid(`Invalid ${name} collection`);
  return records;
}

function parseChanges(bytes) {
  if (bytes === null) return [];
  return bytes.toString("utf8").split("\n").filter((line) => line.trim()).map((line) => {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch (error) {
      throw legacyInvalid("Invalid legacy change log", error);
    }
    if (!plainObject(entry) || typeof entry.id !== "string" || !entry.id) throw legacyInvalid("Invalid legacy change log");
    return entry;
  });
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
  const changes = [...parseChanges(bytes["changes.1.jsonl"]), ...parseChanges(bytes["changes.jsonl"])];
  const files = sources.filter(([name]) => bytes[name] !== null).map(([name, file]) => ({ name, file, sha256: sha256(bytes[name]), size: bytes[name].length }));
  return { patients, visits, changes, files };
}

// Copies the exact source bytes aside before the import commits, so the pre-cutover state stays recoverable.
export async function retainLegacySources(files, backupDir, stamp) {
  if (!files.length) return null;
  const directory = path.join(backupDir, `legacy-import-${stamp}`);
  await fs.mkdir(directory, { recursive: true });
  for (const { name, file } of files) await fs.copyFile(file, path.join(directory, name));
  return directory;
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
