// #138 DB-05: the process's view of the ACTIVE catalog version, read from the clinic database.
//
// A bundle is the immutable content of one catalog version exactly as the database holds it (lib/rx/catalogStore.js
// readActiveCatalog). Every runtime catalog reader (FDA catalog, #51 controlled names, extra-label and exclusion
// detection lists, #102 catalog age manifest, #103 flags diff and catalog) asks this module first.
//
// Database mode (set by the service's start() before anything is served): with no installed bundle the readers throw
// CatalogUnavailableError and never fall back to the files on disk. Without database mode (developer tools, evaluation
// runs and tests that inject their own catalog) the readers keep the reviewed files, as before #138.
export class CatalogUnavailableError extends Error {
  constructor() {
    super("The FDA drug catalog is unavailable");
    this.name = "CatalogUnavailableError";
    this.code = "CATALOG_UNAVAILABLE";
    this.status = 503;
    this.expose = true;
  }
}

let required = false;
let installed = null;
let generation = 0;

const deepFreeze = (value) => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
};

export function requireDatabaseCatalog(on = true) { required = Boolean(on); }
export const isDatabaseCatalogRequired = () => required;

export function installActiveCatalog(bundle) {
  if (!bundle || typeof bundle.catalogVersion !== "string" || typeof bundle.manifestHash !== "string" || !Array.isArray(bundle.catalog?.drugs)) {
    throw new TypeError("Invalid active catalog bundle");
  }
  if (installed && installed.catalogVersion === bundle.catalogVersion && installed.manifestHash === bundle.manifestHash) return installed;
  installed = deepFreeze(bundle);
  generation++;
  return installed;
}

// Tests only: forget the installed bundle (and, unless keepMode, database mode).
export function resetActiveCatalog({ keepMode = false } = {}) {
  installed = null;
  generation++;
  if (!keepMode) required = false;
}

export const activeCatalog = () => installed;
export const activeCatalogGeneration = () => generation;

// The bundle when one is installed; null when files may be used; throws in database mode with nothing installed.
export function databaseCatalogOrNull() {
  if (installed) return installed;
  if (required) throw new CatalogUnavailableError();
  return null;
}

// Memoises a value derived from the current source (bundle generation, or the files when there is none).
export function perVersion(build) {
  let cache = null;
  return () => {
    const bundle = databaseCatalogOrNull();
    const key = bundle ? generation : "files";
    if (!cache || cache.key !== key) cache = { key, value: build(bundle) };
    return cache.value;
  };
}
