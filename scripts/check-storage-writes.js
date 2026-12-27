import { readFile } from "node:fs/promises";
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
  return records.filter(({ operation, path: requested, realPath }) =>
    [requested, realPath].some((target) => forbidden.some((directory) => isWithin(directory, target)) || !isAllowed(target, operation)));
}

export function reportUnexpectedWrites(unexpected) {
  if (!unexpected.length) return;
  console.error("Unexpected filesystem writes:");
  const paths = new Set(unexpected.map((row) => row.path === row.realPath ? row.path : `${row.path} -> ${row.realPath}`));
  for (const target of [...paths].sort()) console.error(`  ${JSON.stringify(target)}`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [log = process.env.VET_FS_RECORD] = process.argv.slice(2);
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
