// Loaded only by the #309 CLI test. Signal when a real import is about to commit, then hold its SQLite writer.
import { writeFileSync } from "node:fs";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { BUSY_TIMEOUT_MS } from "../../lib/storage/sqliteAuthority.js";

const ready = process.env.VET_TEST_LEGACY_IMPORT_READY;
if (process.env.NODE_ENV === "test" && ready && process.argv[1]?.endsWith("/scripts/migrate-legacy-json.js")) {
  const run = StatementSync.prototype.run;
  const exec = DatabaseSync.prototype.exec;
  let importing = false;
  StatementSync.prototype.run = function (...args) {
    const result = run.apply(this, args);
    if (args[0] === "migration_provenance" && JSON.parse(args[1]).retained) importing = true;
    return result;
  };
  DatabaseSync.prototype.exec = function (sql) {
    if (importing && sql === "COMMIT") {
      importing = false;
      writeFileSync(ready, "");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, BUSY_TIMEOUT_MS + 4000);
    }
    return exec.call(this, sql);
  };
}
