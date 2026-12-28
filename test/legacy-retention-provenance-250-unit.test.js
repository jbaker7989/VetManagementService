// #250 unit: legacy source retention keeps exactly the validated, hashed bytes, and a `legacy-import-*` directory
// (the name #21 discovery reads) only ever holds a complete, verified attempt. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { promises as fsp } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { discoverRetainedHistorySources, readLegacyStorage, retainLegacySources } from "../lib/storage/legacyImport.js";

const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const STAMP = "2026-12-27T00-00-00.000Z";

async function source(t, files) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-250-unit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, "backups"));
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(dir, name), text);
  const read = () => readLegacyStorage({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json"), backupDir: path.join(dir, "backups") });
  return { dir, read, backupDir: path.join(dir, "dest", "backups") };
}

test("#250 unit AC1/AC3: the retained copy is the validated two-byte [] even after a four-byte file replaces it", async (t) => {
  const { dir, read, backupDir } = await source(t, { "patients.json": "[]" });
  const legacy = await read();
  const [entry] = legacy.files;
  assert.deepEqual([entry.name, entry.size, entry.sha256], ["patients.json", 2, sha(Buffer.from("[]"))]);
  await writeFile(path.join(dir, "patients.json"), "  []"); // an equivalent JSON file, four bytes
  const retained = await retainLegacySources(legacy.files, backupDir, STAMP);
  const copy = await readFile(path.join(retained, "patients.json"));
  assert.ok(copy.equals(Buffer.from("[]")), "byte for byte the validated input");
  assert.equal(copy.length, entry.size);
  assert.equal(sha(copy), entry.sha256);
  assert.notEqual(sha(copy), sha(Buffer.from("  []")), "not the later file");
});

test("#250 unit AC1: a copy that does not match its ledger entry fails and leaves no retained or staged directory", async (t) => {
  const { read, backupDir } = await source(t, { "patients.json": "[]", "visits.json": "[]" });
  const legacy = await read();
  const wrong = legacy.files.map((entry, i) => i === 1
    ? Object.defineProperty({ ...entry, sha256: "0".repeat(64) }, "bytes", { value: entry.bytes, enumerable: false }) : entry);
  await assert.rejects(retainLegacySources(wrong, backupDir, STAMP), { code: "LEGACY_RETAIN_MISMATCH" });
  assert.deepEqual(await readdir(backupDir), [], "nothing is left in the backup directory");
});

test("#250 unit AC1/AC2 (proven defect): no legacy-import-* directory is visible until every copy is written and verified", async (t) => {
  const { read, backupDir } = await source(t, {
    "patients.json": "[]", "backups/changes.1.jsonl": '{"id":"c-1"}\n', "backups/changes.jsonl": '{"id":"c-2"}\n',
  });
  const legacy = await read();
  assert.deepEqual(legacy.files.map(({ name }) => name), ["patients.json", "changes.1.jsonl", "changes.jsonl"]);
  // Observe the backup directory as the last copy starts: the moment a killed process would leave behind.
  const seen = [];
  const { writeFile: realWrite, open: realOpen } = fsp;
  const observe = async (target) => {
    if (path.basename(String(target)) === "changes.jsonl" && !seen.length) {
      seen.push({ names: await readdir(backupDir), discovered: (await discoverRetainedHistorySources(backupDir)).map(({ label }) => label) });
    }
  };
  fsp.writeFile = async function (target, ...rest) { await observe(target); return realWrite.call(this, target, ...rest); };
  fsp.open = async function (target, ...rest) { await observe(target); return realOpen.call(this, target, ...rest); };
  let retained;
  try { retained = await retainLegacySources(legacy.files, backupDir, STAMP); } finally { Object.assign(fsp, { writeFile: realWrite, open: realOpen }); }
  assert.equal(seen.length, 1, "the last copy was observed");
  assert.deepEqual(seen[0].names.filter((name) => name.startsWith("legacy-import-")), [], "no discoverable directory mid-retention");
  assert.deepEqual(seen[0].discovered, [], "#21 discovery finds no partial cutover copy");
  // Afterwards exactly one complete directory, under the name discovery and the ledger use.
  assert.match(path.basename(retained), /^legacy-import-[0-9TZ.-]+$/);
  assert.deepEqual(await readdir(backupDir), [path.basename(retained)]);
  assert.deepEqual((await readdir(retained)).sort(), ["changes.1.jsonl", "changes.jsonl", "patients.json"]);
  for (const entry of legacy.files) assert.equal(sha(await readFile(path.join(retained, entry.name))), entry.sha256);
});
