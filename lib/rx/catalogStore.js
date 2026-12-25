// #138 DB-05: versioned reference data in the clinic database (both authority adapters).
//
// loadCatalogVersion   one write transaction: the version row, every child row and one clinic.catalog.loaded event.
//                      Idempotent by catalogVersion + manifest hash: the same pair is a no-op ("unchanged"); the same
//                      version with another hash is refused (version_conflict, 409) and nothing is written.
// activateCatalogVersion one write transaction: the #101 database-relative gates against the CURRENT active version,
//                      the pointer move, the activation row and one clinic.catalog.activated event. Any failure (gates,
//                      clinic binding, an injected fault before commit) leaves the previous active version untouched.
// readActiveCatalog    the active version's immutable content as a runtime bundle (lib/rx/activeCatalog.js), or null.
// deployCatalog        the start-up / deploy step: verify + load the reviewed artefacts, activate that version only if
//                      it has never been active (so an operator rollback survives restarts), then read the active one.
// Versions and their rows are never updated or deleted; a rollback is an activation of an earlier version.
import { buildAuditEvent, fingerprint, normalizeActor } from "../auditEvents.js";
import { databaseGates, readCatalogArtifacts } from "./catalogArtifacts.js";

export const CATALOG_LOADED_ACTION = "clinic.catalog.loaded";
export const CATALOG_ACTIVATED_ACTION = "clinic.catalog.activated";

export class CatalogStoreError extends Error {
  constructor(code, status, message, extra = {}) {
    super(message);
    this.name = "CatalogStoreError";
    this.code = code;
    this.status = status;
    this.expose = true;
    Object.assign(this, extra);
  }
}

const sourceOf = (actor) => (actor.type === "system" ? (actor.id === "catalog-cli" ? "cli" : "system") : "ui");
const principal = (actor) => `${actor.type}:${actor.id ?? "unknown"}`;
const clinicOf = async (tx) => (await tx.getMeta("clinic_id")) ?? null;

function authorize(actor) {
  const normalized = normalizeActor(actor);
  if (normalized.type === "system" || (normalized.type === "staff" && normalized.role === "admin")) return normalized;
  throw new CatalogStoreError("permission_denied", 403, "Only the deploy step, the operator CLI or a clinic administrator may change the catalog");
}

const headerOf = ({ drugs: _drugs, ...header }) => header;
const namesMetaOf = ({ names: _names, ...meta }) => meta;

export async function loadCatalogVersion({ authority, candidate, actor, requestId, now = () => new Date() }) {
  const who = authorize(actor);
  const { catalogVersion, manifestHash, manifest, artifacts, content } = candidate;
  return authority.write(async (tx) => {
    const existing = await tx.getCatalogVersion(catalogVersion);
    if (existing) {
      if (existing.manifestHash === manifestHash) return { status: "unchanged", catalogVersion, manifestHash };
      throw new CatalogStoreError("version_conflict", 409, `Catalog ${catalogVersion} is already loaded with different reviewed artefacts`);
    }
    const event = buildAuditEvent({
      action: CATALOG_LOADED_ACTION, outcome: "success", actor: who, ...(requestId ? { requestId } : {}),
      target: { type: "catalog_version", id: catalogVersion }, metadata: { source: sourceOf(who), count: content.catalog.drugs.length },
    }, { boundClinicId: await clinicOf(tx), now: now() });
    await tx.insertCatalogVersion({
      catalogVersion, manifestHash, manifest, artifacts, diff: content.diff ?? null, loadedAt: event.timestamp,
      contentMeta: { catalog: headerOf(content.catalog), controlledNames: namesMetaOf(content.controlledNames) },
      drugs: content.catalog.drugs, controlledNames: content.controlledNames.names, extraLabel: content.extraLabel, exclusions: content.exclusions,
    });
    await tx.insertEvent(event, fingerprint({ operation: CATALOG_LOADED_ACTION, catalogVersion, manifestHash, eventId: event.eventId }));
    return { status: "loaded", catalogVersion, manifestHash };
  });
}

export async function activateCatalogVersion({
  authority, catalogVersion, actor, requestId, now = () => new Date(), gates = {}, acceptGates = false, hooks,
}) {
  const who = authorize(actor);
  return authority.write(async (tx) => {
    const boundClinicId = await clinicOf(tx);
    // Built first: an actor of another clinic is refused (403) before anything is read or written.
    const event = buildAuditEvent({
      action: CATALOG_ACTIVATED_ACTION, outcome: "success", actor: who, ...(requestId ? { requestId } : {}),
      target: { type: "catalog_version", id: catalogVersion }, metadata: { source: sourceOf(who) },
    }, { boundClinicId, now: now() });
    const target = await tx.getCatalogVersion(catalogVersion);
    if (!target) throw new CatalogStoreError("unknown_version", 404, `Catalog ${catalogVersion} is not loaded`);
    const active = await tx.getActiveCatalog();
    if (active?.catalogVersion === catalogVersion) return { status: "already_active", catalogVersion, previousVersion: catalogVersion, gates: [] };
    let gateResult = { pass: true, gates: [] };
    if (active) {
      const [current, next] = [await tx.getCatalogContent(active.catalogVersion), await tx.getCatalogContent(catalogVersion)];
      gateResult = databaseGates({ active: { drugs: current.drugs }, candidate: { drugs: next.drugs }, ...gates });
    }
    if (!gateResult.pass && !acceptGates) {
      throw new CatalogStoreError("gates_tripped", 409, `Catalog ${catalogVersion} tripped the activation gates`, { gates: gateResult.gates });
    }
    // An operator accepted tripped gates: recorded with the closed reason vocabulary (metadata never holds free text).
    if (!gateResult.pass) event.metadata = { ...event.metadata, reason: "approved" };
    await tx.insertEvent(event, fingerprint({ operation: CATALOG_ACTIVATED_ACTION, catalogVersion, eventId: event.eventId }));
    await tx.setActiveCatalog({ catalogVersion, activatedAt: event.timestamp, activatedBy: principal(who), previousVersion: active?.catalogVersion ?? null, eventId: event.eventId });
    return { status: "activated", catalogVersion, previousVersion: active?.catalogVersion ?? null, gates: gateResult.gates };
  }, hooks);
}

// Reads the active pointer and its version in ONE consistent snapshot.
export async function readActiveCatalog({ authority }) {
  return authority.read(async (tx) => {
    const active = await tx.getActiveCatalog();
    if (!active) return null;
    const version = await tx.getCatalogVersion(active.catalogVersion);
    const content = await tx.getCatalogContent(active.catalogVersion);
    if (!version || !content) throw new CatalogStoreError("catalog_inconsistent", 503, "The active catalog version is missing");
    return {
      catalogVersion: version.catalogVersion, manifestHash: version.manifestHash, manifest: version.manifest, artifacts: version.artifacts,
      activatedAt: active.activatedAt, activationSeq: active.seq,
      catalog: { ...version.contentMeta.catalog, drugs: content.drugs },
      controlledNames: { ...version.contentMeta.controlledNames, names: content.controlledNames },
      extraLabel: content.extraLabel, exclusions: content.exclusions, diff: version.diff,
    };
  });
}

export async function catalogStatus({ authority }) {
  return authority.read(async (tx) => ({
    active: await tx.getActiveCatalog(),
    versions: (await tx.listCatalogVersions()).map(({ catalogVersion, manifestHash, drugCount, loadedAt }) => ({ catalogVersion, manifestHash, drugCount, loadedAt })),
    activations: await tx.listCatalogActivations(),
  }));
}

export async function deployCatalog({ authority, dir, actor, gates, now }) {
  const candidate = await readCatalogArtifacts(dir);
  const load = await loadCatalogVersion({ authority, candidate, actor, now });
  const history = await authority.read(async (tx) => ({ active: await tx.getActiveCatalog(), activations: await tx.listCatalogActivations() }));
  let activation;
  if (history.active?.catalogVersion === candidate.catalogVersion) activation = { status: "already_active", catalogVersion: candidate.catalogVersion };
  else if (history.activations.some((row) => row.catalogVersion === candidate.catalogVersion)) {
    activation = { status: "previously_activated", catalogVersion: candidate.catalogVersion, activeVersion: history.active?.catalogVersion ?? null };
  } else activation = await activateCatalogVersion({ authority, catalogVersion: candidate.catalogVersion, actor, gates, now });
  return { load, activation, bundle: await readActiveCatalog({ authority }) };
}
