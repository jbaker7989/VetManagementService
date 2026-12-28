import assert from "node:assert/strict";
import test from "node:test";

test("HA-06 AC1: the SQL policy accepts expansions and rejects destructive forms", async () => {
  const { checkMigration } = await import("../scripts/check-migrations.js");
  const check = (sql, version = "010-example.sql") => checkMigration({ version, sql }, { lastReleased: 7, previousAppVersion: "1.0.0", appVersion: "1.1.0" });
  assert.deepEqual(check(`CREATE TABLE added (id text);
    ALTER TABLE existing ADD COLUMN note text;
    ALTER TABLE existing ADD COLUMN added integer DEFAULT 0 NOT NULL;
    CREATE INDEX ON existing (note);
    CREATE VIEW v AS SELECT 'TRUNCATE' AS "DROP TABLE"; /* DROP COLUMN */
  `), []);
  for (const sql of [
    'DROP TABLE existing', 'DROP TABLE "existing"', 'ALTER TABLE existing DROP COLUMN old',
    'ALTER TABLE existing DROP old', 'ALTER TABLE existing RENAME COLUMN old TO new',
    'ALTER TABLE existing ALTER COLUMN old TYPE int', 'ALTER TABLE existing ALTER old SET DATA TYPE int',
    'ALTER TABLE existing ALTER COLUMN old SET NOT NULL',
    'ALTER TABLE existing ALTER old SET NOT NULL, ALTER other SET DEFAULT 0',
    'ALTER TABLE existing DROP CONSTRAINT old', 'TRUNCATE TABLE existing',
    'DROP SCHEMA public CASCADE', 'DROP VIEW old', 'CREATE OR REPLACE VIEW old AS SELECT 1',
  ]) assert.ok(check(sql).length, sql);
  assert.deepEqual(check('DROP TABLE existing', '007-history.sql'), []);
  assert.deepEqual(check('ALTER TABLE existing ALTER COLUMN old SET DEFAULT 0, ALTER COLUMN old SET NOT NULL'), []);
});

test("HA-06 AC1: a contract names an already released compatibility floor and a later applying release", async () => {
  const { checkMigration } = await import("../scripts/check-migrations.js");
  const check = (sql) => checkMigration({ version: "010-example.sql", sql }, { lastReleased: 7, previousAppVersion: "1.1.0", appVersion: "1.2.0" });
  const drop = "DROP TABLE old;";
  assert.deepEqual(check(`-- min-app-version: 1.1.0\n-- contract: 1.1.0 Release 1.1 stopped reading this table\n${drop}`), []);
  assert.ok(check(`-- contract: unknown reason\n${drop}`).length);
  assert.ok(check(`-- min-app-version: 1.2.0\n-- contract: 1.2.0 unshipped\n${drop}`).length);
  assert.ok(check(`-- min-app-version: 1.0.0\n-- contract: 1.1.0 mismatched floor\n${drop}`).length);
  assert.ok(check(`${drop}\n-- contract: 1.1.0 too late`).length);
});

test("HA-06 AC3: compare app versions including prereleases and reject malformed identities", async () => {
  const { compareAppVersions } = await import("../lib/storage/migrationCompatibility.js");
  assert.equal(compareAppVersions("1.0.0+build", "1.0.0"), 0);
  assert.equal(compareAppVersions("1.2.0", "1.10.0"), -1);
  assert.equal(compareAppVersions("2.0.0", "1.10.0"), 1);
  assert.equal(compareAppVersions("1.0.0-rc.2", "1.0.0-rc.10"), -1);
  assert.equal(compareAppVersions("1.0.0-rc.10", "1.0.0"), -1);
  for (const malformed of ["", "main", "v1.0.0", "1.0", "01.0.0", "1.0.0-01", "1.0.0-rc."]) {
    assert.throws(() => compareAppVersions(malformed, "1.0.0"), /Invalid application version/);
  }
});
