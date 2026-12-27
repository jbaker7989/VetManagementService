// #209 DEP-04 unit: the one-time legacy JSON import decision, the explicit source reader and the value-free report.
// Synthetic fixtures only (test/fixtures/legacy-json).
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { LegacyImportRefusal, decideLegacyImport, legacyImportReport } from "../lib/legacyJsonImport.js";
import { readLegacySource, retainLegacySources } from "../lib/storage/legacyImport.js";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "legacy-json");
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

const file = (name, digest = "a".repeat(64), size = 2) => ({ name, sha256: digest, size });
const SOURCE = Object.freeze({ files: [file("patients.json"), file("visits.json", "b".repeat(64))], clinicId: null });
const EMPTY = Object.freeze({ patientCount: 0, visitCount: 0, revisionCount: 0, provenance: null, boundClinicId: null });

async function copyFixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-legacy-unit-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await cp(FIXTURE, directory, { recursive: true });
  return directory;
}

test("#209 unit AC1: the import decision covers empty, nonempty, already imported and different targets", () => {
  assert.deepEqual(decideLegacyImport({ source: SOURCE, target: EMPTY }), { action: "import", clinicId: null });
  // A database created by startup holds a zero-count ledger with no sources: still importable while empty.
  const startupLedger = { sources: [], patientCount: 0, visitCount: 0, changeCount: 0 };
  assert.equal(decideLegacyImport({ source: SOURCE, target: { ...EMPTY, provenance: startupLedger } }).action, "import");
  for (const target of [{ ...EMPTY, patientCount: 1 }, { ...EMPTY, visitCount: 3 }, { ...EMPTY, revisionCount: 1 }]) {
    assert.deepEqual(decideLegacyImport({ source: SOURCE, target }), { action: "refuse", code: "TARGET_NOT_EMPTY" });
  }
  // The ledger names the same clinical files: a rerun after success is a no-op, even once the clinic has new records.
  const same = { sources: [...SOURCE.files, file("changes.jsonl", "c".repeat(64), 9)] };
  assert.equal(decideLegacyImport({ source: SOURCE, target: { ...EMPTY, patientCount: 5, revisionCount: 9, provenance: same } }).action, "already_imported");
  // A growing change log does not make it a different source.
  const grown = { ...SOURCE, files: [...SOURCE.files, file("changes.jsonl", "d".repeat(64), 20)] };
  assert.equal(decideLegacyImport({ source: grown, target: { ...EMPTY, provenance: same } }).action, "already_imported");
  const other = { sources: [file("patients.json", "e".repeat(64)), file("visits.json", "b".repeat(64))] };
  assert.deepEqual(decideLegacyImport({ source: SOURCE, target: { ...EMPTY, provenance: other } }), { action: "refuse", code: "ALREADY_IMPORTED_DIFFERENT" });
  const onlyPatients = { sources: [file("patients.json")] };
  assert.equal(decideLegacyImport({ source: SOURCE, target: { ...EMPTY, provenance: onlyPatients } }).code, "ALREADY_IMPORTED_DIFFERENT");
});

test("#209 unit AC1: a source without collection files is refused", () => {
  for (const files of [[], [file("changes.jsonl")], [file("changes.1.jsonl"), file("changes.jsonl")]]) {
    assert.deepEqual(decideLegacyImport({ source: { files, clinicId: null }, target: EMPTY }), { action: "refuse", code: "NO_SOURCE" });
  }
  assert.equal(decideLegacyImport({ source: { files: [file("visits.json")], clinicId: null }, target: EMPTY }).action, "import");
});

test("#209 unit AC1: clinic identities must agree wherever present, and the agreed one is bound", () => {
  const marker = { ...SOURCE, clinicId: "north" };
  assert.deepEqual(decideLegacyImport({ source: marker, target: EMPTY }), { action: "import", clinicId: "north" });
  assert.deepEqual(decideLegacyImport({ source: SOURCE, target: EMPTY, configuredClinicId: "north" }), { action: "import", clinicId: "north" });
  assert.deepEqual(decideLegacyImport({ source: SOURCE, target: { ...EMPTY, boundClinicId: "north" } }), { action: "import", clinicId: "north" });
  assert.deepEqual(decideLegacyImport({ source: marker, target: { ...EMPTY, boundClinicId: "north" }, configuredClinicId: "north" }), { action: "import", clinicId: "north" });
  for (const [source, target, configuredClinicId] of [
    [marker, EMPTY, "south"],
    [marker, { ...EMPTY, boundClinicId: "south" }, undefined],
    [SOURCE, { ...EMPTY, boundClinicId: "south" }, "north"],
  ]) {
    assert.deepEqual(decideLegacyImport({ source, target, configuredClinicId }), { action: "refuse", code: "CLINIC_MISMATCH" });
  }
  // A mismatch is refused even for an otherwise already-imported source: never report success for the wrong clinic.
  const same = { sources: [...SOURCE.files] };
  assert.equal(decideLegacyImport({ source: marker, target: { ...EMPTY, boundClinicId: "south", provenance: same } }).code, "CLINIC_MISMATCH");
});

test("#209 unit AC1: the explicit source reader validates every file and the marker before anything is written", async (t) => {
  const good = await copyFixture(t);
  const source = await readLegacySource(good);
  assert.deepEqual(source.patients.map(({ id }) => id), ["p-0001", "p-0002"]);
  assert.deepEqual(source.visits.map(({ id }) => id), ["v-0001"]);
  assert.equal(source.changes.length, 1);
  assert.equal(source.clinicId, "synthetic-clinic");
  assert.deepEqual(source.files.map(({ name }) => name).sort(), ["changes.jsonl", "patients.json", "visits.json"]);
  for (const entry of source.files) assert.equal(entry.sha256, sha(await readFile(entry.file)));

  for (const [label, name, content, code] of [
    ["truncated JSON", "patients.json", "[{\"id\":\"p-1\"", "LEGACY_INVALID"],
    ["malformed row", "visits.json", "[null]", "LEGACY_INVALID"],
    ["duplicate id", "patients.json", JSON.stringify([{ id: "p-1" }, { id: "p-1" }]), "LEGACY_INVALID"],
    ["malformed change log", "backups/changes.jsonl", "{not json\n", "LEGACY_INVALID"],
    ["malformed marker", ".clinic-id", "not a clinic id!\n", "CLINIC_BINDING_INVALID"],
  ]) {
    const directory = await copyFixture(t);
    await writeFile(path.join(directory, name), content);
    await assert.rejects(readLegacySource(directory), (error) => error.code === code && !error.message.includes(directory), label);
  }
  const linked = await copyFixture(t);
  await rm(path.join(linked, ".clinic-id"));
  await symlink(path.join(FIXTURE, ".clinic-id"), path.join(linked, ".clinic-id"));
  await assert.rejects(readLegacySource(linked), { code: "CLINIC_BINDING_INVALID" }, "a symlinked marker is refused");
  const none = await mkdtemp(path.join(os.tmpdir(), "vet-legacy-none-"));
  t.after(() => rm(none, { recursive: true, force: true }));
  assert.deepEqual((await readLegacySource(none)).files, []);
});

test("#209 unit AC1 (provenance edge case): retained copies hold exactly the validated, hashed bytes", async (t) => {
  const directory = await copyFixture(t);
  await writeFile(path.join(directory, "patients.json"), "[]");
  const source = await readLegacySource(directory);
  // The input changes after validation and hashing: the retained copy must still be the bytes that were read.
  await writeFile(path.join(directory, "patients.json"), "  []");
  const backupDir = path.join(directory, "dest-backups");
  const retained = await retainLegacySources(source.files, backupDir, "2026-12-26T00-00-00.000Z");
  for (const entry of source.files) {
    const copy = await readFile(path.join(retained, entry.name));
    assert.equal(copy.length, entry.size, `${entry.name} size matches the ledger`);
    assert.equal(sha(copy), entry.sha256, `${entry.name} hash matches the ledger`);
  }
});

test("#209 unit AC1: the report carries the outcome, codes and counts only", () => {
  const line = legacyImportReport({ outcome: "imported", patientCount: 2, visitCount: 1, changeCount: 1,
    sources: [{ name: "patients.json", sha256: "a".repeat(64), size: 10 }] });
  assert.match(line, /^legacy-json import: imported/);
  assert.match(line, /patients=2 visits=1 changes=1/);
  const refused = legacyImportReport({ outcome: "refused", code: "CLINIC_MISMATCH" });
  assert.match(refused, /refused \(CLINIC_MISMATCH\)/);
  const error = new LegacyImportRefusal("TARGET_NOT_EMPTY");
  assert.equal(error.code, "TARGET_NOT_EMPTY");
  assert.equal(error.expose, true);
  assert.doesNotMatch(error.message, /\//);
  assert.throws(() => new LegacyImportRefusal("SOMETHING_ELSE"), /Unknown/);
});
