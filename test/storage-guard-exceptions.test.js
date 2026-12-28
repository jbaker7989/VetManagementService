// Round 19 validation F2 (#144): PostgreSQL mode still writes the backups/changes.jsonl compatibility projection under
// VET_DATA_DIR. Its removal is DEP-01 (#206). Until then the guard tolerates exactly that projection (its directory, its
// appends and its one rotation) and nothing else, so every other write under the data directory still fails.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const row = (operation, target) => ({ operation, path: target, realPath: target });

test("F2 unit: the #206 exception names its issue and covers only the projection under the PostgreSQL data directory", async () => {
  const { POSTGRES_DATA_DIR_EXCEPTIONS, findUnexpectedWrites } = await import("../scripts/check-storage-writes.js");
  assert.ok(POSTGRES_DATA_DIR_EXCEPTIONS.length > 0);
  for (const exception of POSTGRES_DATA_DIR_EXCEPTIONS) {
    assert.equal(exception.issue, "#206");
    assert.ok(exception.operations?.length, "each exception lists its operations");
  }
  const dataDir = path.join(os.tmpdir(), "vet-f2-unit", "clinic");
  const allowed = [
    row("mkdirSync", path.join(dataDir, "backups")),
    row("appendFileSync", path.join(dataDir, "backups", "changes.jsonl")),
    row("writeFileSync", path.join(dataDir, "backups", "changes.jsonl")), // Node's appendFileSync calls it with flag "a"
    row("renameSync", path.join(dataDir, "backups", "changes.jsonl")),
    row("renameSync", path.join(dataDir, "backups", "changes.1.jsonl")),
  ];
  const refused = [
    row("unlinkSync", path.join(dataDir, "backups", "changes.jsonl")), // only appends and rotation
    row("symlinkSync", path.join(dataDir, "backups", "changes.jsonl")),
    row("appendFileSync", path.join(dataDir, "backups", "changes.2.jsonl")),
    row("appendFileSync", path.join(dataDir, "backups", "snapshot.json")),
    row("writeFile", path.join(dataDir, "backups", "changes.jsonl", "nested")),
    row("mkdirSync", path.join(dataDir, "backups", "snapshots")),
    row("writeFile", path.join(dataDir, "patients.json")),
    row("appendFileSync", path.join(dataDir, "changes.jsonl")),
    row("appendFileSync", path.join(ROOT, "backups", "changes.jsonl")), // never widens the repository allowlist
  ];
  const postgres = { storage: "postgres", dataDir };
  assert.deepEqual(findUnexpectedWrites(allowed, postgres), []);
  assert.deepEqual(findUnexpectedWrites(refused, postgres).map(({ path: target }) => target), refused.map(({ path: target }) => target));
  // A projection reached through a symlink still resolves into the forbidden directory and is judged by its real path.
  const alias = { operation: "appendFileSync", path: path.join(os.tmpdir(), "elsewhere", "changes.jsonl"), realPath: path.join(dataDir, "snapshot.json") };
  assert.equal(findUnexpectedWrites([alias], postgres).length, 1);
  // In SQLite mode the repository allowlist alone applies: the projection in the repository is still refused.
  assert.equal(findUnexpectedWrites([row("appendFileSync", path.join(ROOT, "backups", "changes.jsonl"))], { storage: "sqlite", dataDir }).length, 1);
});

test("F2 integration: only the #206 projection may remain in a PostgreSQL data directory", async (t) => {
  const { unexpectedPostgresDataFiles } = await import("../scripts/check-storage-writes.js");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "vet-f2-data-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  assert.deepEqual(await unexpectedPostgresDataFiles(dataDir), []);
  await mkdir(path.join(dataDir, "backups"));
  await writeFile(path.join(dataDir, "backups", "changes.jsonl"), "{}\n");
  await writeFile(path.join(dataDir, "backups", "changes.1.jsonl"), "{}\n");
  assert.deepEqual(await unexpectedPostgresDataFiles(dataDir), []);
  await writeFile(path.join(dataDir, "backups", "snapshot.json"), "{}");
  await writeFile(path.join(dataDir, "clinic.sqlite"), "");
  assert.deepEqual(await unexpectedPostgresDataFiles(dataDir), ["backups/snapshot.json", "clinic.sqlite"]);
});
