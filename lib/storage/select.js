// #136 storage selection (plan round 8, K4). SQLite selects no authority, so createStore keeps its default
// SQLite authority unchanged. PostgreSQL selects the K2 adapter (#135) on one pool built from the validated
// settings. The driver and adapter load on first use: SQLite deployments never load pg.
import { logError } from "../log.js";
import { assertStoragePolicy, pgPoolOptions, readStorageConfig } from "./config.js";
import { operatingMode } from "../startupChecks.js";
import { storageUnavailable } from "./errors.js";

const defaultLoaders = {
  loadAdapter: () => import("./postgresAuthority.js"),
  loadPg: () => import("pg"),
};

const poolClass = (module) => module?.default?.Pool ?? module?.Pool;

// Builds the configured pool. Errors on idle clients are reported without details; without a listener
// they would crash the process.
export async function openPool(config, { loadPg = defaultLoaders.loadPg } = {}) {
  const Pool = poolClass(await loadPg());
  const pool = new Pool(pgPoolOptions(config));
  pool.on("error", () => logError("storage: idle PostgreSQL connection failed"));
  return pool;
}

export async function endPool(pool) {
  if (!pool || pool.ending || pool.ended) return;
  await pool.end();
}

function lazyPostgresAuthority(config, loaders) {
  let opening;
  let closing;
  let closed = false;

  const open = () => {
    if (closed) return Promise.reject(storageUnavailable());
    opening ??= (async () => {
      const [adapter, pool] = await Promise.all([loaders.loadAdapter(), openPool(config, loaders)]);
      try {
        return { adapter, pool, authority: adapter.createPostgresAuthority({ pool, schema: config.schema }) };
      } catch (error) {
        await endPool(pool).catch(() => {});
        throw error;
      }
    })().catch((error) => {
      opening = undefined;
      throw storageUnavailable(error);
    });
    return opening;
  };

  return {
    clockSource: "database", // #178 HA-02 (K2): t.now() is the database clock
    async ready() { return (await open()).authority.ready(); },
    async read(work) { return (await open()).authority.read(work); },
    async write(work, hooks) { return (await open()).authority.write(work, hooks); },
    async probeWrite() { return (await open()).authority.probeWrite(); },
    async acquireLock(name, options) { return (await open()).authority.acquireLock(name, options); }, // #140
    // #236: the adapter's pool and retry figures for the metrics scrape (lib/metrics.js), from the same memoised pool
    // and authority the store uses; never a pool of its own. Closed or failed to open: STORAGE_UNAVAILABLE, which the
    // collector reports as the database source down with its samples missing.
    async metrics() { return (await open()).authority.metrics(); },
    // Closes the authority (no new transactions), then drains the pool once. Idempotent.
    close() {
      closing ??= (async () => {
        closed = true;
        if (!opening) return;
        let opened;
        try { opened = await opening; } catch { return; }
        try { await opened.authority.close(); } finally { await endPool(opened.pool); }
      })();
      return closing;
    },
    // K2 postgresHealth, through this wrapper (see databaseReadiness).
    async health() {
      const { adapter, authority } = await open();
      return adapter.postgresHealth(authority);
    },
  };
}

export function selectAuthority(config, loaders = {}) {
  if (config.storage !== "postgres") return undefined;
  return lazyPostgresAuthority(config, { ...defaultLoaders, ...loaders });
}

// One selection per process, shared by the web app's store, the MCP server's store, the operator CLIs and server
// readiness. #211: in production it refuses anything but PostgreSQL before an authority exists, so no SQLite file is
// opened or created. server.js requires an explicit VET_MODE first; for the MCP server and CLIs a missing VET_MODE is
// development (they never required it), and the image sets VET_MODE=production for every container entry point.
let configured;
export function configuredAuthority(env = process.env) {
  if (!configured) assertStoragePolicy(env, operatingMode(env, { fallback: "development" }));
  configured ??= { authority: selectAuthority(readStorageConfig(env)) };
  return configured.authority;
}

const SAFE_VERSION = /^[A-Za-z0-9_.-]{1,64}$/;

// Readiness view of the database: null for SQLite (its readiness is the store's own checks), otherwise only
// { status, migrationVersion }. Connection details and error text never leave this function.
export async function databaseReadiness(authority) {
  if (typeof authority?.health !== "function") return null;
  try {
    const health = await authority.health();
    const version = health?.migrationVersion;
    const migrationVersion = (typeof version === "string" && SAFE_VERSION.test(version)) || Number.isSafeInteger(version) ? version : null;
    return { status: health?.ok === true ? "ok" : "unavailable", migrationVersion };
  } catch {
    return { status: "unavailable", migrationVersion: null };
  }
}
