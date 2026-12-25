// MA-22: the server's catalog, loaded on first use. It forwards the WHOLE catalog interface, so a method added to
// createDrugCatalog can never again be missing only in production (test/ma-agent-safety.test.js checks parity).
// load() is called on every use, so a caller may return a different active catalog version over time.
const VALUES = ["source", "asOf", "catalogVersion", "sourceAsOf", "size"];
const METHODS = ["names", "search", "get"];

export function createLazyCatalog(load) {
  const lazy = {};
  for (const key of VALUES) Object.defineProperty(lazy, key, { enumerable: true, get: () => load()[key] });
  for (const key of METHODS) lazy[key] = (...args) => load()[key](...args);
  return Object.freeze(lazy);
}
