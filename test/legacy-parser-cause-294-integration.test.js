// #294 integration: readLegacyStorage / readLegacySource and the in-process import command on real temporary files
// with bad JSON. The error that reaches the caller holds no source value at any depth, and keeps the file and
// position when the parser gives one. Real files, real SQLite destination. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import util from "node:util";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readLegacySource, readLegacyStorage } from "../lib/storage/legacyImport.js";
import { migrateLegacyJson } from "../scripts/migrate-legacy-json.js";
import { AUTHORITY_FILE } from "../lib/store.js";

const CANARY = "Zq7x";
const FIXTURE_VALUES = [CANARY, "Synthetic Biscuit", "Example Owner"];

async function sourceDir(t, files) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-294-src-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(path.join(directory, "backups"));
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(directory, name), text);
  return directory;
}
const storagePaths = (directory) => ({ patientsPath: path.join(directory, "patients.json"), visitsPath: path.join(directory, "visits.json"), backupDir: path.join(directory, "backups") });

function assertValueFree(error, extra = []) {
  const logged = [util.inspect(error, { depth: Infinity, showHidden: true }), JSON.stringify(error), String(error.stack), util.format("%o", error)].join("\n");
  for (const value of [...FIXTURE_VALUES, ...extra]) assert.ok(!logged.includes(value), `no "${value}" in what a caller could log:\n${logged}`);
  assert.doesNotMatch(logged, /is not valid JSON|Unexpected token/);
  assert.equal(error.cause, undefined);
}

const BAD = {
  "patients.json": `[{"id":"p-1","name":"Synthetic Biscuit","owner":{"name":${CANARY}}}]`,
  "visits.json": `[{"id":"v-1","patientId":"p-1","notes":${CANARY}}]`,
  "backups/changes.1.jsonl": `{"id":"c-1"}\n{"id":"c-2","note":${CANARY}}\n`,
  "backups/changes.jsonl": `{"id":"c-3"}\n{"id":"c-4","note":${CANARY}}\n`,
};

test("#294 integration AC1/AC2: each bad legacy source reaches the caller with no source text", async (t) => {
  for (const [name, text] of Object.entries(BAD)) {
    const directory = await sourceDir(t, { [name]: text });
    const error = await readLegacyStorage(storagePaths(directory)).then(() => assert.fail(`${name} was accepted`), (caught) => caught);
    assert.equal(error.code, "LEGACY_INVALID", name);
    assertValueFree(error, [directory]);
    if (name.endsWith(".jsonl")) assert.deepEqual(error.position, { file: path.basename(name), line: 2 });
  }
});

test("#294 integration AC1: a positioned parse error names the file, line and column only", async (t) => {
  const directory = await sourceDir(t, { "visits.json": `[\n  {"id":"v-1","notes":"${CANARY}" "x"}\n]\n` });
  const error = await readLegacySource(directory).then(() => assert.fail("accepted"), (caught) => caught);
  assertValueFree(error, [directory]);
  assert.deepEqual(error.position, { file: "visits.json", offset: 31, line: 2, column: 30 });
});

test("#294 integration AC2: an invalid clinic marker and the in-process import command stay value-free", async (t) => {
  const marker = await sourceDir(t, { ".clinic-id": `${CANARY} not a clinic\n`, "patients.json": "[]" });
  const markerError = await readLegacySource(marker).then(() => assert.fail("accepted"), (caught) => caught);
  assert.equal(markerError.code, "CLINIC_BINDING_INVALID");
  assertValueFree(markerError, [marker]);

  const source = await sourceDir(t, { "patients.json": BAD["patients.json"] });
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "vet-294-dest-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const env = { VET_STORAGE: "sqlite", VET_DATA_DIR: dataDir, VET_CLINIC_ID: "synthetic-clinic" };
  const error = await migrateLegacyJson({ source, dataDir }, { env }).then(() => assert.fail("imported"), (caught) => caught);
  assert.equal(error.code, "LEGACY_INVALID");
  assertValueFree(error, [source, dataDir]);
  assert.equal(existsSync(path.join(dataDir, AUTHORITY_FILE)), false, "nothing was created before validation");
});
