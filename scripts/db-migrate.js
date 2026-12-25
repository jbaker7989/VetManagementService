#!/usr/bin/env node
// #136 one-shot PostgreSQL migration job: `npm run db:migrate` (Compose service `migrate`, run before the app).
// Runs the K2 migratePostgres (#135) as the schema owner in DATABASE_URL, then drains its pool.
// Exit codes: 0 migrated or already current, 1 refused or failed. Output never includes the URL or driver text.
import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { log as defaultLog, logError } from "../lib/log.js";
import { readStorageConfig } from "../lib/storage/config.js";
import { endPool, openPool } from "../lib/storage/select.js";

export async function runMigrate({
  env = process.env,
  loadAdapter = () => import("../lib/storage/postgresAuthority.js"),
  loadPg = () => import("pg"),
  log = defaultLog,
} = {}) {
  const config = readStorageConfig(env);
  if (config.storage !== "postgres") throw new Error("db:migrate requires VET_STORAGE=postgres");
  const adapter = await loadAdapter();
  const pool = await openPool(config, { loadPg });
  try {
    await adapter.migratePostgres({ pool, schema: config.schema });
  } finally {
    await endPool(pool);
  }
  log(`db:migrate: complete (schema ${config.schema})`);
}

// Configuration errors are our own fixed messages; anything else is reduced to a code.
const CONFIG_ERROR = /^(VET_|DATABASE_URL |db:migrate requires)/;
const reason = (error) => (typeof error?.code === "string" && /^[A-Z0-9_]{1,40}$/.test(error.code) ? error.code : "error");

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await runMigrate();
  } catch (error) {
    logError(CONFIG_ERROR.test(error?.message ?? "") ? `db:migrate: ${error.message}` : `db:migrate: migration failed (${reason(error)})`);
    process.exitCode = 1;
  }
}
