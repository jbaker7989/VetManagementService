// #141 DB-08 end-to-end: `npm run migrate:sqlite-to-pg` as a real process against PostgreSQL 16, as the app role,
// then the app's store on PostgreSQL. Needs VET_PG_TEST_URL; skipped clearly without it.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createStore } from "../lib/store.js";
import { postgresFactory } from "./storage-contract/postgresFactory.js";
import { appRoleUrl, populatedSqlite, sourceDigest } from "./helpers/migrationFixture.js";
import { TEST_CLINIC_LOCATION } from "./helpers/app.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function npmMigrate(args, env) {
  return new Promise((resolve) => {
    const child = spawn("npm", ["run", "--silent", "migrate:sqlite-to-pg", "--", ...args], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("exit", (code) => resolve({ code, stdout, stderr }));
  });
}

if (process.env.VET_PG_TEST_URL) {
  test("end-to-end: npm run migrate:sqlite-to-pg moves a clinic to PostgreSQL, re-runs idempotently and fails on tampering", async (t) => {
    const source = await populatedSqlite(t);
    const target = await postgresFactory(t);
    const url = await appRoleUrl(target.pool);
    const password = new URL(process.env.VET_PG_TEST_URL).password;
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url };
    const before = sourceDigest(source.file);
    const args = ["--from", source.file, "--schema", target.authority.schema];

    const dry = await npmMigrate([...args, "--dry-run"], env);
    assert.equal(dry.code, 0, dry.stderr);
    assert.equal(JSON.parse(dry.stdout).status, "dry_run");
    assert.equal(Number((await target.pool.query("SELECT count(*) AS n FROM records")).rows[0].n), 0);

    const first = await npmMigrate([...args, "--to", url, "--batch-size", "3"], env);
    assert.equal(first.code, 0, first.stderr + first.stdout);
    const report = JSON.parse(first.stdout);
    assert.equal(report.status, "migrated");
    assert.equal(report.ok, true);
    for (const output of [first.stdout + first.stderr, dry.stdout + dry.stderr]) {
      assert.ok(!password || !output.includes(password), "the password never appears");
      assert.doesNotMatch(output, /Synthetic|Owner|postgres:\/\//, "no values or URL appear");
    }
    assert.equal(sourceDigest(source.file), before);

    const again = await npmMigrate(args, env);
    assert.equal(again.code, 0, again.stderr);
    assert.equal(JSON.parse(again.stdout).status, "verified");

    // The app, switched to PostgreSQL, serves the migrated clinic.
    const authority = target.make();
    const store = createStore({ patientsPath: path.join(target.directory, "patients.json"), visitsPath: path.join(target.directory, "visits.json"), authority, clinicLocation: TEST_CLINIC_LOCATION });
    assert.deepEqual(await store.listPatients(), source.snapshot.patientsApi);
    assert.equal((await store.getClinicBinding()).authorityClinicId, source.snapshot.clinicId);

    await target.pool.query("DELETE FROM records WHERE collection = 'visits'");
    const failed = await npmMigrate(args, env);
    assert.equal(failed.code, 3, failed.stderr);
    const failure = JSON.parse(failed.stdout);
    assert.equal(failure.ok, false);
    assert.ok(failure.problems.some((problem) => problem.table === "records" && problem.check === "count"));
    assert.doesNotMatch(failed.stdout + failed.stderr, /Synthetic|postgres:\/\//);
  });
} else test("DB-08 migration end-to-end skipped: set VET_PG_TEST_URL to run against PostgreSQL 16", { skip: true }, () => {});
