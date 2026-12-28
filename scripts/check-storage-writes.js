import { readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { canonicalPath, isWithin } from "../test/helpers/fsWritePaths.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const repo = (...parts) => path.join(ROOT, ...parts);
const TEMP = os.tmpdir();
const REAL_TEMP = canonicalPath(TEMP);
const REAL_ROOT = canonicalPath(ROOT);

export const ALLOWED_STORAGE_WRITES = Object.freeze([
  // Test fixtures and transient process files, including the OS's real temp directory on macOS.
  { directory: TEMP, temp: true },
  // Local eval reports and captures, separate from the reviewed reference recordings.
  { directory: repo("eval", "reports") },
  { directory: repo("eval", "captures") },
  // Refresh outputs and their atomic publication staging directory.
  { file: repo("agent-home", "rx", "fda-approved-drugs.json") },
  { file: repo("agent-home", "rx", "catalog-manifest.json") },
  { file: repo("agent-home", "rx", "catalog-diff.json") },
  { file: repo("agent-home", "rx", "catalog-diff.md") },
  { file: repo("agent-home", "rx"), operations: ["mkdir", "mkdirSync"] },
  { directory: repo("agent-home", "rx"), staged: /^\.catalog-stage-[^/]+(?:\/|$)/ },
  // The refresh job's build log and gate report.
  { file: repo("catalog-build.log") },
  { file: repo("catalog-gates.md") },
  // Dependency tooling may put transient compiler caches here.
  { directory: repo("node_modules", ".cache") },
]);

// PostgreSQL mode keeps every clinical write in the database, so the guard refuses any write under VET_DATA_DIR. The one
// known exception is the backups/changes.jsonl compatibility projection in lib/store.js (and its single rotation), whose
// removal is DEP-01 (#206). Paths are relative to the data directory and matched exactly, per operation; delete these
// entries with #206.
// Node's appendFile and appendFileSync call writeFile and writeFileSync with flag "a", which the recorder also sees.
const PROJECTION_APPENDS = ["appendFile", "appendFileSync", "writeFile", "writeFileSync"];
const PROJECTION_ROTATION = ["rename", "renameSync"];
export const POSTGRES_DATA_DIR_EXCEPTIONS = Object.freeze([
  { issue: "#206", file: "backups", operations: ["mkdir", "mkdirSync"] },
  { issue: "#206", file: "backups/changes.jsonl", operations: [...PROJECTION_APPENDS, ...PROJECTION_ROTATION] },
  { issue: "#206", file: "backups/changes.1.jsonl", operations: PROJECTION_ROTATION },
]);
const PROJECTION_FILES = new Set(["backups", "backups/changes.jsonl", "backups/changes.1.jsonl"]);

function relativeTo(directory, target) {
  return path.relative(directory, target).split(path.sep).join("/");
}

function postgresException(directories, target, operation) {
  return directories.some((directory) => isWithin(directory, target) && POSTGRES_DATA_DIR_EXCEPTIONS.some(({ file, operations }) =>
    relativeTo(directory, target) === file && operations.includes(operation)));
}

// Files left in a PostgreSQL data directory after a session: everything except the #206 projection.
export async function unexpectedPostgresDataFiles(dataDir) {
  const entries = await readdir(dataDir, { recursive: true, withFileTypes: true });
  return entries.map((entry) => relativeTo(dataDir, path.join(entry.parentPath, entry.name)))
    .filter((name) => !PROJECTION_FILES.has(name)).sort();
}

export async function readWriteRecords(log) {
  const source = await readFile(log, "utf8");
  return source.split("\n").filter(Boolean).map((line, index) => {
    let row;
    try { row = JSON.parse(line); } catch { throw new Error(`Invalid filesystem record at line ${index + 1}`); }
    if (typeof row?.operation !== "string" || typeof row.path !== "string" || !path.isAbsolute(row.path) ||
      typeof row.realPath !== "string" || !path.isAbsolute(row.realPath)) {
      throw new Error(`Invalid filesystem record at line ${index + 1}`);
    }
    return row;
  });
}

function isAllowed(target, operation) {
  return ALLOWED_STORAGE_WRITES.some(({ directory, file, staged, operations, temp }) => {
    if (operations && !operations.includes(operation)) return false;
    if (file) return path.relative(file, target) === "";
    if (staged) return staged.test(path.relative(directory, target).split(path.sep).join("/"));
    if (temp) return !isWithin(ROOT, target) && !isWithin(REAL_ROOT, target) &&
      (isWithin(directory, target) || isWithin(REAL_TEMP, target));
    return isWithin(directory, target);
  });
}

export function findUnexpectedWrites(records, { storage, dataDir } = {}) {
  if (storage === "postgres" && !dataDir) throw new Error("PostgreSQL write checking requires a data directory");
  const forbidden = storage === "postgres" ? [path.resolve(dataDir), canonicalPath(path.resolve(dataDir))] : [];
  const refused = (target, operation) => forbidden.some((directory) => isWithin(directory, target)) &&
    !postgresException(forbidden, target, operation);
  return records.filter(({ operation, path: requested, realPath }) =>
    [requested, realPath].some((target) => refused(target, operation) || !isAllowed(target, operation)));
}

export function reportUnexpectedWrites(unexpected) {
  if (!unexpected.length) return;
  console.error("Unexpected filesystem writes:");
  const paths = new Set(unexpected.map((row) => row.path === row.realPath ? row.path : `${row.path} -> ${row.realPath}`));
  for (const target of [...paths].sort()) console.error(`  ${JSON.stringify(target)}`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [log] = process.argv.slice(2);
    if (!log) throw new Error("Usage: node scripts/check-storage-writes.js <record.ndjson>");
    const records = await readWriteRecords(log);
    const unexpected = findUnexpectedWrites(records);
    reportUnexpectedWrites(unexpected);
    if (unexpected.length) process.exitCode = 1;
    else console.log(`Storage write check passed (${records.length} records).`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
