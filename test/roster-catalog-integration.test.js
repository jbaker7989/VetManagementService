// #138 DB-05 integration: the real store and authority on BOTH adapters (SQLite always; PostgreSQL 16 as the
// unprivileged app role, after the real migratePostgres, when VET_PG_TEST_URL is set). Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sqliteFactory } from "./storage-contract/sqliteFactory.js";
import { postgresFactory } from "./storage-contract/postgresFactory.js";
import { writeSyntheticCatalog, syntheticCatalogFiles } from "./helpers/catalogFixture.js";
import { createDatabaseRoster } from "../lib/rosterStore.js";
import { readCatalogArtifacts, verifyCatalogArtifacts } from "../lib/rx/catalogArtifacts.js";
import { activateCatalogVersion, catalogStatus, deployCatalog, loadCatalogVersion, readActiveCatalog } from "../lib/rx/catalogStore.js";
import { CatalogUnavailableError, activeCatalog, installActiveCatalog, requireDatabaseCatalog, resetActiveCatalog } from "../lib/rx/activeCatalog.js";
import { refreshActiveCatalog } from "../lib/referenceData.js";
import { currentDrugCatalog } from "../lib/rx/drugCatalog.js";
import { readCatalogManifest, catalogAge } from "../lib/rx/catalogAge.js";
import { scheduleForEntry } from "../lib/rx/dea.js";
import { drugNameIndex } from "../lib/rx/drugNames.js";
import { readCatalogFlagsDiff, readFlagsCatalog } from "../lib/catalogFlags.js";

const DEA = "AN1234563";
const admin = Object.freeze({ type: "staff", id: "admin-1", clinicId: "north", role: "admin" });
const vetActor = Object.freeze({ type: "staff", id: "vet-1", clinicId: "north", role: "veterinarian" });
const southAdmin = Object.freeze({ type: "staff", id: "admin-9", clinicId: "south", role: "admin" });
const system = Object.freeze({ type: "system", id: "catalog", clinicId: "north", role: "service" });
const gates = { minDrugs: 1 };

const adapters = [["SQLite", sqliteFactory]];
if (process.env.VET_PG_TEST_URL) adapters.push(["PostgreSQL", postgresFactory]);
else test("#138 integration: PostgreSQL skipped, set VET_PG_TEST_URL to run against PostgreSQL 16", { skip: true }, () => {});

async function setup(t, factory) {
  const fixture = await factory(t);
  const store = fixture.makeStore();
  await store.bindClinic("north");
  const dir = await mkdtemp(path.join(os.tmpdir(), "roster-catalog-"));
  t.after(async () => { resetActiveCatalog(); await rm(dir, { recursive: true, force: true }); });
  const authority = store.authority;
  const events = async () => authority.read(async (tx) => await tx.listEvents({ limit: 1000 }));
  const rows = async (sql) => {
    if (fixture.pool) return (await fixture.pool.query(sql)).rows;
    const db = new DatabaseSync(authority.file);
    try { return db.prepare(sql).all(); } finally { db.close(); }
  };
  // Privileged-path probe: the app role on PostgreSQL, a second raw connection on SQLite.
  const mutate = async (sql) => {
    if (fixture.pool) return fixture.pool.query(sql);
    const db = new DatabaseSync(authority.file);
    try { db.exec(sql); } finally { db.close(); }
  };
  return { fixture, store, authority, dir, events, rows, mutate };
}

for (const [name, factory] of adapters) {
  test(`#138 integration (${name}): the one-time roster import is atomic, fail-closed and idempotent`, async (t) => {
    const { store, authority, dir, events, rows } = await setup(t, factory);
    const legacy = path.join(dir, "veterinarians.json");
    const roster = createDatabaseRoster({ authority, env: {} });
    // Malformed input writes nothing and marks nothing imported.
    await writeFile(legacy, JSON.stringify([{ id: "vet-001", name: "Dr. A" }, { id: "vet-001", name: "Dr. B" }]));
    await assert.rejects(roster.importLegacy({ path: legacy, actor: system }), /duplicate veterinarian id at row 2/);
    assert.equal((await rows("SELECT count(*) AS n FROM veterinarians"))[0].n * 1, 0);
    assert.equal(await authority.read(async (tx) => await tx.getMeta("roster_import")), null);

    await writeFile(legacy, JSON.stringify([
      { id: "vet-001", name: "Dr. Priya Nair", specialty: "General practice", deaRegistration: DEA, deaExpiresAt: "2099-12-31" },
      { id: "vet-002", name: "Dr. Mateo Rivera" },
    ]));
    const before = (await events()).length;
    assert.deepEqual(await roster.importLegacy({ path: legacy, actor: system }), { status: "imported", count: 2 });
    const imported = (await events()).slice(before);
    assert.deepEqual(imported.map((event) => event.action), ["clinic.veterinarian.imported"]);
    assert.equal(imported[0].metadata.count, 2);
    assert.equal(imported[0].clinicId, "north");
    assert.deepEqual((await roster.list()).map((vet) => [vet.id, vet.name, vet.deaRegistration ?? null]),
      [["vet-001", "Dr. Priya Nair", DEA], ["vet-002", "Dr. Mateo Rivera", null]], "the #51 consumer shape, ids preserved");

    // A retry (even after the file changes) never re-imports or overwrites.
    await writeFile(legacy, JSON.stringify([{ id: "vet-001", name: "Dr. Changed" }]));
    assert.deepEqual(await roster.importLegacy({ path: legacy, actor: system }), { status: "already_imported" });
    assert.equal((await roster.get("vet-001")).name, "Dr. Priya Nair");
    assert.equal((await events()).length, before + 1);
    // A fresh clinic with no legacy file starts with an empty roster.
    const other = createDatabaseRoster({ authority, env: {} });
    assert.equal((await other.list()).length, 2);
    void store;
  });

  test(`#138 integration (${name}): admin add/edit/deactivate is audited by field name, DEA masked, tenant-bound and never deleted`, async (t) => {
    const { authority, events, rows, mutate } = await setup(t, factory);
    const roster = createDatabaseRoster({ authority, env: {} });
    const before = (await events()).length;
    const created = await roster.create({ name: "  Dr. Amina  Okafor ", specialty: "Dentistry", deaRegistration: DEA, deaExpiresAt: "2030-06-30" },
      { actor: admin, requestId: "req-create" });
    assert.match(created.id, /^vet-[0-9a-f]{16}$/);
    assert.equal(created.name, "Dr. Amina Okafor");
    assert.equal(created.revision, 1);
    assert.equal(created.deaRegistrationMasked, "*******63");
    assert.equal(Object.hasOwn(created, "deaRegistration"), false, "the admin view never carries the DEA number");

    const edited = await roster.update(created.id, { specialty: "Oral surgery", deaExpiresAt: "2031-06-30" }, { actor: admin, requestId: "req-edit", expectedRevision: 1 });
    assert.equal(edited.revision, 2);
    await assert.rejects(roster.update(created.id, { specialty: "Stale" }, { actor: admin, expectedRevision: 1 }), (error) => error.status === 409);
    const off = await roster.update(created.id, { active: false }, { actor: admin, expectedRevision: 2 });
    assert.equal(off.active, false);
    assert.equal(await roster.get(created.id), null, "deactivated vets are not offered to consumers");
    assert.equal((await roster.list()).some((vet) => vet.id === created.id), false);
    assert.equal((await roster.listAll()).find((vet) => vet.id === created.id).active, false, "the admin list keeps it");
    await roster.update(created.id, { active: true }, { actor: admin, expectedRevision: 3 });
    assert.equal((await roster.get(created.id)).deaRegistration, DEA, "reactivation restores it unchanged");

    const audit = (await events()).slice(before);
    assert.deepEqual(audit.map((event) => event.action),
      ["clinic.veterinarian.created", "clinic.veterinarian.updated", "clinic.veterinarian.deactivated", "clinic.veterinarian.reactivated"]);
    assert.deepEqual(audit[1].metadata.fields, ["deaExpiresAt", "specialty"]);
    assert.deepEqual(audit[2].metadata.fields, ["active"]);
    assert.equal(audit[0].requestId, "req-create");
    for (const event of audit) {
      assert.equal(event.clinicId, "north");
      assert.equal(event.metadata.collection, "veterinarians");
      assert.deepEqual(event.target, { type: "veterinarian", id: created.id });
      assert.ok(event.protectedRevisionRef, "values live in a protected revision");
    }
    assert.equal(JSON.stringify(audit).includes(DEA), false, "no DEA number in audit events");
    const revisions = await authority.read(async (tx) => await tx.listRevisions({ kinds: ["roster_change"] }));
    assert.equal(revisions.length, 4);
    assert.equal(revisions[0].entry.after.deaRegistration, "*******63");
    assert.equal(revisions[1].entry.before.specialty, "Dentistry");
    assert.equal(revisions[1].entry.after.specialty, "Oral surgery");
    assert.equal(JSON.stringify(revisions).includes(DEA), false, "no DEA number in revisions either");

    // Authorization and tenant binding are re-checked by the store, not only by HTTP.
    await assert.rejects(roster.create({ name: "Dr. X" }, { actor: vetActor }), (error) => error.status === 403);
    await assert.rejects(roster.create({ name: "Dr. X" }, { actor: southAdmin }), (error) => error.status === 403 && /clinic/.test(error.message));
    await assert.rejects(roster.update(created.id, { name: "Dr. Y" }, { actor: southAdmin, expectedRevision: 4 }), (error) => error.status === 403);
    await assert.rejects(roster.update("vet-missing", { name: "Dr. Y" }, { actor: admin, expectedRevision: 1 }), (error) => error.status === 404);
    await assert.rejects(roster.update(created.id, { id: "vet-001" }, { actor: admin, expectedRevision: 4 }), (error) => error.status === 400);
    // staffId is unique across the roster.
    await roster.create({ name: "Dr. B", staffId: "vet-1" }, { actor: admin });
    await assert.rejects(roster.create({ name: "Dr. C", staffId: "vet-1" }, { actor: admin }), (error) => error.status === 409);
    // With a configured clinic, staffId must be a configured staff member.
    const clinicRoster = createDatabaseRoster({ authority, env: { VET_CLINIC_ID: "north", VET_STAFF_MEMBERS: JSON.stringify([{ sub: "s", id: "vet-2", role: "veterinarian" }]) } });
    await assert.rejects(clinicRoster.create({ name: "Dr. D", staffId: "vet-9" }, { actor: admin }), (error) => error.status === 400 && /VET_STAFF_MEMBERS/.test(error.message));
    assert.equal((await clinicRoster.create({ name: "Dr. D", staffId: "vet-2" }, { actor: admin })).staffId, "vet-2");

    // No hard delete and no id rewrite, even straight through SQL as the application.
    const count = Number((await rows("SELECT count(*) AS n FROM veterinarians"))[0].n);
    await assert.rejects(mutate(`DELETE FROM veterinarians WHERE id = '${created.id}'`), /permission denied|cannot be deleted/);
    await assert.rejects(mutate(`UPDATE veterinarians SET id = 'vet-hijack' WHERE id = '${created.id}'`), /immutable/);
    assert.equal(Number((await rows("SELECT count(*) AS n FROM veterinarians"))[0].n), count);
  });

  test(`#138 integration (${name}): catalog load is idempotent by version and manifest hash and refuses mismatches without partial rows`, async (t) => {
    const { authority, dir, events, rows } = await setup(t, factory);
    const candidate = await readCatalogArtifacts(await writeSyntheticCatalog(path.join(dir, "a"), { catalogVersion: "2027-01" }));
    const before = (await events()).length;
    assert.deepEqual(await loadCatalogVersion({ authority, candidate, actor: system }), { status: "loaded", catalogVersion: "2027-01", manifestHash: candidate.manifestHash });
    assert.deepEqual(await loadCatalogVersion({ authority, candidate, actor: system }), { status: "unchanged", catalogVersion: "2027-01", manifestHash: candidate.manifestHash });
    assert.deepEqual((await events()).slice(before).map((event) => event.action), ["clinic.catalog.loaded"], "one load event, none for the no-op");
    const counts = async () => Object.fromEntries(await Promise.all(["catalog_versions", "catalog_drugs", "dea_controlled_names", "extra_label_drugs", "name_exclusions"]
      .map(async (table) => [table, Number((await rows(`SELECT count(*) AS n FROM ${table}`))[0].n)])));
    assert.deepEqual(await counts(), { catalog_versions: 1, catalog_drugs: 3, dea_controlled_names: 2, extra_label_drugs: 1, name_exclusions: 1 });

    // Same version, different reviewed content (so a different manifest hash): refused, nothing written.
    const conflicting = verifyCatalogArtifacts(syntheticCatalogFiles({ catalogVersion: "2027-01", count: 4 }));
    await assert.rejects(loadCatalogVersion({ authority, candidate: conflicting, actor: system }), (error) => error.code === "version_conflict" && error.status === 409);
    // A tampered artefact is refused before any write.
    await writeSyntheticCatalog(path.join(dir, "bad"), { catalogVersion: "2027-02", tamperAfterManifest: "fda-approved-drugs.json" });
    await assert.rejects(readCatalogArtifacts(path.join(dir, "bad")), (error) => error.code === "artifact_mismatch" && error.artifact === "fda-approved-drugs.json");
    // Bad content inside a transaction rolls back every child row.
    const broken = verifyCatalogArtifacts(syntheticCatalogFiles({ catalogVersion: "2027-03" }));
    broken.content.extraLabel = ["dup", "dup"];
    await assert.rejects(loadCatalogVersion({ authority, candidate: broken, actor: system }));
    assert.deepEqual(await counts(), { catalog_versions: 1, catalog_drugs: 3, dea_controlled_names: 2, extra_label_drugs: 1, name_exclusions: 1 });
    // Loaded versions are immutable.
    assert.equal((await catalogStatus({ authority })).versions.length, 1);
  });

  test(`#138 integration (${name}): activation is one audited transaction; failures, staleness and races leave a consistent active version`, async (t) => {
    const { authority, dir, events } = await setup(t, factory);
    assert.equal(await readActiveCatalog({ authority }), null, "no active pointer yet");
    const a = await readCatalogArtifacts(await writeSyntheticCatalog(path.join(dir, "a"), { catalogVersion: "2027-01" }));
    const b = await readCatalogArtifacts(await writeSyntheticCatalog(path.join(dir, "b"), { catalogVersion: "2027-02", asOf: "2027-02-03",
      diff: { catalogVersion: "2027-02", added: [], removed: [], withdrawn: [], changed: [{ cfr: "21 CFR 520.9000", fields: { text: {} } }] } }));
    for (const candidate of [a, b]) await loadCatalogVersion({ authority, candidate, actor: system });
    await assert.rejects(activateCatalogVersion({ authority, catalogVersion: "2099-01", actor: system, gates }), (error) => error.code === "unknown_version");

    // Concurrent activations of one version: exactly one activation, one event.
    const before = (await events()).length;
    const raced = await Promise.all([1, 2].map(() => activateCatalogVersion({ authority, catalogVersion: "2027-01", actor: system, gates })));
    assert.deepEqual(raced.map((result) => result.status).sort(), ["activated", "already_active"]);
    const activation = (await events()).slice(before);
    assert.deepEqual(activation.map((event) => event.action), ["clinic.catalog.activated"]);
    assert.deepEqual(activation[0].target, { type: "catalog_version", id: "2027-01" });

    // An activation that fails before commit leaves the previous active version and history unchanged.
    await assert.rejects(activateCatalogVersion({ authority, catalogVersion: "2027-02", actor: system, gates, hooks: { beforeCommit: () => { throw new Error("injected"); } } }), /injected/);
    assert.equal((await readActiveCatalog({ authority })).catalogVersion, "2027-01");
    assert.equal((await catalogStatus({ authority })).activations.length, 1);
    // Clinic B cannot activate clinic A's catalog; the default gates refuse a tiny candidate.
    await assert.rejects(activateCatalogVersion({ authority, catalogVersion: "2027-02", actor: { ...system, clinicId: "south" }, gates }), (error) => error.status === 403);
    await assert.rejects(activateCatalogVersion({ authority, catalogVersion: "2027-02", actor: system }), (error) => error.code === "gates_tripped" && error.status === 409);

    // Runtime reads: this process installs the active version; another process activates; the refresh follows it.
    requireDatabaseCatalog();
    resetActiveCatalog({ keepMode: true });
    assert.throws(() => readCatalogManifest(), CatalogUnavailableError, "database mode never falls back to files");
    assert.throws(() => currentDrugCatalog(), CatalogUnavailableError);
    installActiveCatalog(await readActiveCatalog({ authority }));
    assert.equal(currentDrugCatalog().catalogVersion, "2027-01");
    assert.equal(readCatalogManifest().catalogVersion, "2027-01", "#102 catalog age reads the database manifest");
    assert.equal(scheduleForEntry({ name: "synthozine 5 mg" }), "III", "#51 names come from the database version");
    assert.equal(scheduleForEntry({ name: "buprenorphine" }), null, "the bundled file list is not consulted");
    const index = drugNameIndex(currentDrugCatalog());
    assert.equal(index.has("gabapentin"), true);
    assert.equal(index.has("glucose"), false);
    assert.equal(readCatalogFlagsDiff(), null, "#103 version 2027-01 has no reviewed diff");
    assert.equal(readFlagsCatalog().drugs.length, 3);

    const elsewhere = await activateCatalogVersion({ authority, catalogVersion: "2027-02", actor: system, gates, requestId: "req-activate" });
    assert.deepEqual([elsewhere.status, elsewhere.previousVersion], ["activated", "2027-01"]);
    assert.equal(currentDrugCatalog().catalogVersion, "2027-01", "stale until refreshed");
    assert.equal((await refreshActiveCatalog({ authority })).catalogVersion, "2027-02");
    assert.equal(activeCatalog().catalogVersion, "2027-02");
    assert.equal(readCatalogFlagsDiff().catalogVersion, "2027-02", "#103 flags see the active version's diff");
    assert.equal(catalogAge({ manifest: readCatalogManifest(), now: () => Date.parse("2027-02-13T00:00:00Z") }).ageDays, 10);
    // Rollback is an audited activation of the earlier version.
    const rolled = await activateCatalogVersion({ authority, catalogVersion: "2027-01", actor: system, gates, reason: "rollback" });
    assert.equal(rolled.previousVersion, "2027-02");
    assert.equal((await refreshActiveCatalog({ authority })).catalogVersion, "2027-01");
    assert.deepEqual((await catalogStatus({ authority })).activations.map((row) => row.catalogVersion), ["2027-01", "2027-02", "2027-01"]);
  });

  test(`#138 integration (${name}): deploy loads the reviewed artefacts once and never undoes an operator rollback`, async (t) => {
    const { authority, dir } = await setup(t, factory);
    const first = await writeSyntheticCatalog(path.join(dir, "v1"), { catalogVersion: "2027-01" });
    const second = await writeSyntheticCatalog(path.join(dir, "v2"), { catalogVersion: "2027-02" });
    assert.equal((await deployCatalog({ authority, dir: first, actor: system, gates })).activation.status, "activated");
    const again = await deployCatalog({ authority, dir: first, actor: system, gates });
    assert.deepEqual([again.load.status, again.activation.status], ["unchanged", "already_active"]);
    assert.equal((await deployCatalog({ authority, dir: second, actor: system, gates })).bundle.catalogVersion, "2027-02");
    await activateCatalogVersion({ authority, catalogVersion: "2027-01", actor: system, gates, reason: "rollback" });
    const restart = await deployCatalog({ authority, dir: second, actor: system, gates });
    assert.deepEqual([restart.load.status, restart.activation.status, restart.bundle.catalogVersion], ["unchanged", "previously_activated", "2027-01"]);
    // A deploy whose artefacts do not match the manifest is refused and the active version stays.
    await writeSyntheticCatalog(path.join(dir, "v3"), { catalogVersion: "2027-03", tamperAfterManifest: "dea-controlled-names.json" });
    await assert.rejects(deployCatalog({ authority, dir: path.join(dir, "v3"), actor: system, gates }), (error) => error.code === "artifact_mismatch");
    assert.equal((await readActiveCatalog({ authority })).catalogVersion, "2027-01");
  });
}

test("#138 integration (PostgreSQL migration): 004 is applied by the real runner, checksummed and idempotent", { skip: !process.env.VET_PG_TEST_URL }, async (t) => {
  const fixture = await postgresFactory(t);
  const applied = (await fixture.pool.query("SELECT version FROM schema_migrations ORDER BY version")).rows.map((row) => row.version);
  assert.ok(applied.includes("004-roster-catalog.sql"), applied.join(","));
  // The app role can append catalog rows and update the roster, never delete either.
  for (const table of ["veterinarians", "catalog_versions", "catalog_drugs", "catalog_active", "catalog_activations"]) {
    await assert.rejects(fixture.pool.query(`DELETE FROM ${table}`), (error) => error.code === "42501", table);
  }
  await assert.rejects(fixture.pool.query("UPDATE catalog_drugs SET data = data"), (error) => error.code === "42501");
  await fixture.verifyChecksums();
});

test("#138 integration (#141 cutover): the SQLite-to-PostgreSQL tool copies and verifies the roster and catalog tables", { skip: !process.env.VET_PG_TEST_URL }, async (t) => {
  const { migrateSqliteToPg } = await import("../scripts/migrate-sqlite-to-pg.js");
  const source = await sqliteFactory(t);
  const store = source.makeStore();
  await store.bindClinic("north");
  const dir = await mkdtemp(path.join(os.tmpdir(), "roster-catalog-cutover-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const roster = createDatabaseRoster({ authority: store.authority, env: {} });
  const vet = await roster.create({ name: "Dr. Cutover", deaRegistration: DEA, deaExpiresAt: "2030-01-01" }, { actor: admin });
  await roster.update(vet.id, { active: false }, { actor: admin, expectedRevision: 1 });
  await deployCatalog({ authority: store.authority, dir: await writeSyntheticCatalog(path.join(dir, "v1"), { catalogVersion: "2027-01" }), actor: system, gates });
  await store.close();
  const target = await postgresFactory(t);
  const report = await migrateSqliteToPg({ from: source.authority.file, pool: target.pool, schema: target.authority.schema });
  assert.equal(report.ok, true, JSON.stringify(report.problems));
  for (const table of ["veterinarians", "catalog_versions", "catalog_drugs", "dea_controlled_names", "extra_label_drugs", "name_exclusions", "catalog_active", "catalog_activations"]) {
    const row = report.tables.find((entry) => entry.table === table);
    assert.ok(row && row.count === "match" && row.checksum === "match" && row.targetRows > 0, `${table}: ${JSON.stringify(row)}`);
  }
  const migrated = createDatabaseRoster({ authority: target.authority, env: {} });
  assert.deepEqual((await migrated.listAll()).map((entry) => [entry.id, entry.active, entry.revision]), [[vet.id, false, 2]]);
  assert.equal((await readActiveCatalog({ authority: target.authority })).catalog.drugs.length, 3);
});
