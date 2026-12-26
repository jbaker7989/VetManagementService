// #136 storage settings (plan round 8, K4). Read once at startup; an invalid value stops startup (#86 style).
// DATABASE_URL is a secret: it is never logged, echoed in errors, serialised or shown by util.inspect.
import { inspect } from "node:util";
import { positiveIntEnv } from "../envConfig.js";

export const STORAGE_BACKENDS = Object.freeze(["sqlite", "postgres"]);
export const PG_SSL_MODES = Object.freeze(["require", "verify-full", "disable"]);
export const PG_SCHEMA = "vetscribe";
export const PG_CONNECT_TIMEOUT_MS = 5000;

const blank = (value) => value === undefined || value === null || String(value).trim() === "";

// Integer settings use the shared #86 helper (K1): unset or blank means the default, anything else must be a
// plain decimal integer inside [min, max] or startup stops.
const integerSetting = (env, name, fallback, range) => positiveIntEnv(env, name, fallback, range);

function databaseUrlSetting(raw, ssl) {
  if (blank(raw)) throw new Error("DATABASE_URL is required when VET_STORAGE is postgres");
  const text = String(raw).trim();
  let url;
  try { url = new URL(text); } catch { url = null; }
  if (!url || !["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname) {
    throw new Error("DATABASE_URL must be a postgres:// or postgresql:// URL with a host");
  }
  // The driver lets URL ssl options override the pool's ssl setting, which could weaken VET_PG_SSL.
  if (ssl && [...url.searchParams.keys()].some((key) => /^ssl/i.test(key))) {
    throw new Error("DATABASE_URL must not set ssl options when VET_PG_SSL is set");
  }
  return text;
}

export function readStorageConfig(env = process.env) {
  const storage = blank(env.VET_STORAGE) ? "sqlite" : String(env.VET_STORAGE).trim();
  if (!STORAGE_BACKENDS.includes(storage)) throw new Error("VET_STORAGE must be sqlite or postgres");
  const poolMax = integerSetting(env, "VET_PG_POOL_MAX", 10, { min: 1, max: 100 });
  const statementTimeoutMs = integerSetting(env, "VET_PG_STATEMENT_TIMEOUT_MS", 30000, { min: 100, max: 600000 });
  const idleTimeoutMs = integerSetting(env, "VET_PG_IDLE_TIMEOUT_MS", 30000, { min: 1000, max: 3600000 });
  const ssl = blank(env.VET_PG_SSL) ? null : String(env.VET_PG_SSL).trim();
  if (ssl !== null && !PG_SSL_MODES.includes(ssl)) throw new Error("VET_PG_SSL must be require, verify-full or disable");
  if (storage === "sqlite") return Object.freeze({ storage });

  if (!blank(env.VET_CLINIC_ID) && ssl !== "require" && ssl !== "verify-full") {
    throw new Error("VET_PG_SSL must be require or verify-full when VET_CLINIC_ID is set");
  }
  const databaseUrl = databaseUrlSetting(env.DATABASE_URL, ssl);
  const visible = { storage, schema: PG_SCHEMA, poolMax, statementTimeoutMs, idleTimeoutMs, ssl };
  const config = { ...visible };
  Object.defineProperties(config, {
    // Non-enumerable: spread, Object.keys, JSON and inspect never carry the secret.
    databaseUrl: { value: databaseUrl, enumerable: false },
    toJSON: { value: () => ({ ...visible }), enumerable: false },
    [inspect.custom]: { value: () => ({ ...visible }), enumerable: false },
  });
  return Object.freeze(config);
}

// #211 DEP-06: production runs on PostgreSQL only. Stable and value-free (no URL, no setting value), meant for operators.
export const PRODUCTION_SQLITE_REFUSED = "VET_STORAGE must be postgres in production: SQLite is for development, tests and " +
  "evaluation only. Move this clinic with npm run migrate:sqlite-to-pg, then set VET_STORAGE=postgres and DATABASE_URL " +
  "(docs/devops/production-runbook.md, Cutover)";

// Every reason production storage cannot start, as { variable, message }, using readStorageConfig's own parsing.
// Unset, blank, sqlite and malformed values all fail to select PostgreSQL and get the one refusal; a postgres value
// with bad settings gets readStorageConfig's existing message (each starts with the variable it is about).
export function productionStorageProblems(env = process.env) {
  if (blank(env.VET_STORAGE) || String(env.VET_STORAGE).trim() !== "postgres") {
    return [{ variable: "VET_STORAGE", message: PRODUCTION_SQLITE_REFUSED }];
  }
  try {
    readStorageConfig(env);
    return [];
  } catch (error) {
    return [{ variable: /^[A-Z][A-Z0-9_]*/.exec(error.message)?.[0] ?? "VET_STORAGE", message: error.message }];
  }
}

// Called by the process storage selection (select.js configuredAuthority) before any authority is built or opened.
export function assertStoragePolicy(env = process.env, mode) {
  if (mode !== "production") return;
  const problems = productionStorageProblems(env);
  if (!problems.length) return;
  throw Object.assign(new Error(`Production mode refuses to start: ${problems.map((p) => p.message).join("; ")}`),
    { expose: true, code: "PRODUCTION_STORAGE_REFUSED", variables: problems.map((p) => p.variable) });
}

const SSL_OPTIONS = {
  require: () => ({ rejectUnauthorized: false }),
  "verify-full": () => ({ rejectUnauthorized: true }),
  disable: () => false,
};

// pg.Pool options for a postgres config. Unset VET_PG_SSL leaves TLS to the URL's own sslmode.
export function pgPoolOptions(config) {
  const options = {
    connectionString: config.databaseUrl,
    max: config.poolMax,
    statement_timeout: config.statementTimeoutMs,
    idleTimeoutMillis: config.idleTimeoutMs,
    // Fixed: an unreachable database fails a checkout in seconds instead of hanging requests.
    connectionTimeoutMillis: PG_CONNECT_TIMEOUT_MS,
  };
  if (config.ssl) options.ssl = SSL_OPTIONS[config.ssl]();
  return options;
}
