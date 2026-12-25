// #136 storage settings (plan round 8, K4). Read once at startup; an invalid value stops startup (#86 style).
// DATABASE_URL is a secret: it is never logged, echoed in errors, serialised or shown by util.inspect.
import { inspect } from "node:util";

export const STORAGE_BACKENDS = Object.freeze(["sqlite", "postgres"]);
export const PG_SSL_MODES = Object.freeze(["require", "verify-full", "disable"]);
export const PG_SCHEMA = "vetscribe";
export const PG_CONNECT_TIMEOUT_MS = 5000;

const blank = (value) => value === undefined || value === null || String(value).trim() === "";

// Same rules and message as K1 positiveIntEnv (#86); the coordinator switches these onto it after #86 merges.
function integerSetting(env, name, fallback, { min, max }) {
  const raw = env[name];
  if (blank(raw)) return fallback;
  const text = String(raw).trim();
  const value = Number(text);
  if (!/^-?\d+$/.test(text) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  }
  return value;
}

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
