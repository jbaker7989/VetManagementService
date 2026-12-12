// Strict reader for pre-#15 JSON storage (patients.json, visits.json, backups/changes*.jsonl).
// Legacy files are migration INPUT only. Everything is validated in full before the authority
// accepts any of it: malformed or ambiguous data fails closed and is never treated as an empty clinic.

import crypto from "node:crypto";
import path from "node:path";
import { promises as fs } from "node:fs";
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
