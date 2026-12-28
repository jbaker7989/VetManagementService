#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { APP_VERSION, compareAppVersions, migrationHeaders } from "../lib/storage/migrationCompatibility.js";
import { MIGRATION_COMPATIBILITY_PROTOCOL, createPostgresAuthority } from "../lib/storage/postgresAuthority.js";
import { readStorageConfig } from "../lib/storage/config.js";
import { openPool } from "../lib/storage/select.js";
import { checkMigration } from "./check-migrations.js";

export async function migrationStatus({ rolling = false } = {}) {
  const config = readStorageConfig();
  if (config.storage !== "postgres") throw new Error("Migration status requires PostgreSQL");
  const pool = await openPool(config);
  const authority = createPostgresAuthority({ pool, schema: config.schema });
  try {
    const { pending, ...status } = await authority.migrationStatus({ allowPending: rolling });
    if (rolling && Number.parseInt(status.appliedMigration, 10) > status.migrationVersion) {
      throw new Error("Use rollback for a release older than the applied schema");
    }
    const migrations = pending.map((migration) => {
      const { minAppVersion, contract } = migrationHeaders(migration.sql);
      if (contract !== undefined || checkMigration(migration, { requireHeader: true }).length ||
          compareAppVersions(APP_VERSION, minAppVersion) < 0) {
        throw new Error("Pending migration requires cutover");
      }
      return { version: migration.version, minAppVersion };
    });
    return { ...status, appVersion: APP_VERSION, protocol: MIGRATION_COMPATIBILITY_PROTOCOL, pending: migrations };
  } finally {
    await authority.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await migrationStatus()));
  } catch (error) {
    console.error(error.code === "SCHEMA_APP_VERSION_UNSUPPORTED" ? error.code : "PostgreSQL migration status unavailable");
    process.exitCode = 1;
  }
}
