// pg-pool can emit 57P01 after end() resolves when PostgreSQL finishes closing an idle backend.
// Compatibility checks drop their throwaway databases after ending pools, so absorb only that
// expected teardown event. All errors from an active pool, and every other error, remain fatal.
export function withCompatPool(pg, options) {
  const pool = new pg.Pool(options);
  pool.on("error", (error) => {
    if (pool.ending && error?.code === "57P01") return;
    throw error;
  });
  return pool;
}
