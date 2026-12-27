// #138 DB-05: the veterinarian roster in the clinic database, managed by clinic administrators with an audit trail.
//
// createDatabaseRoster({ authority, env }) keeps the roster interface every consumer already uses (list() and get()
// return ACTIVE entries in the #51 shape, including the DEA pair the prescription checks need) and adds the admin
// operations. Every change is ONE authority write: the row, one clinic.veterinarian.* audit event (changed field NAMES
// only, collection "veterinarians") and one protected revision (kind roster_change) holding the before and after
// values with the DEA number masked. The DEA number never reaches audit events, revisions, errors or admin views.
// There is no delete: deactivation (active = false) is an ordinary, reversible, audited edit. Ids never change.
// Authorization is re-checked here (staff admin, or the system import), and the clinic comes from the store binding:
// an actor of another clinic is refused by the audit builder before anything is written.
import { readFile } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { buildAuditEvent, fingerprint, normalizeActor } from "./auditEvents.js";
import {
  ROSTER_FIELDS, RosterValidationError, maskDea, maskedRosterView, newVeterinarianId, normalizeVeterinarianInput, parseLegacyRoster, rosterChangeFields,
} from "./veterinarians.js";

export const ROSTER_REVISION_KIND = "roster_change";
export const ROSTER_IMPORT_META = "roster_import";
export const ROSTER_ACTIONS = Object.freeze({
  created: "clinic.veterinarian.created", updated: "clinic.veterinarian.updated", deactivated: "clinic.veterinarian.deactivated",
  reactivated: "clinic.veterinarian.reactivated", imported: "clinic.veterinarian.imported",
});
// HTTP denials and failures of the admin routes (server.js) use this action.
export const ROSTER_ADMIN_ACTION = "clinic.veterinarian.admin";

export class RosterError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "RosterError";
    this.status = status;
    this.expose = true;
  }
}
const notFound = () => new RosterError("Veterinarian not found", 404);

// The #51 consumer shape: absent optional fields are omitted, exactly like the JSON roster.
const consumerView = (row) => ({
  id: row.id, name: row.name,
  ...(row.specialty ? { specialty: row.specialty } : {}),
  ...(row.staffId ? { staffId: row.staffId } : {}),
  ...(row.deaRegistration ? { deaRegistration: row.deaRegistration, deaExpiresAt: row.deaExpiresAt } : {}),
});
// The admin view: every row, DEA masked, with the revision an edit must send back.
export const adminView = (row) => ({
  id: row.id, name: row.name, specialty: row.specialty, staffId: row.staffId, deaRegistrationMasked: maskDea(row.deaRegistration),
  deaExpiresAt: row.deaExpiresAt, active: row.active, revision: row.revision, createdAt: row.createdAt, updatedAt: row.updatedAt,
});
const valuesOf = (row) => (row ? maskedRosterView(Object.fromEntries(ROSTER_FIELDS.map((field) => [field, row[field] ?? null]))) : null);

function requireAdmin(actor) {
  const normalized = normalizeActor(actor);
  if (normalized.type !== "staff" || normalized.role !== "admin") throw new RosterError("Administrator role required", 403);
  return normalized;
}

// #48: with a configured clinic every staffId must be a configured staff member.
function checkStaffLink(staffId, env) {
  if (!staffId || !env.VET_CLINIC_ID) return;
  let members = [];
  try { members = JSON.parse(env.VET_STAFF_MEMBERS || "[]"); } catch { /* clinicIdentity refuses this configuration at start-up */ }
  if (!Array.isArray(members) || !members.some((member) => member?.id === staffId)) {
    throw new RosterValidationError("staffId is not a staff member in VET_STAFF_MEMBERS");
  }
}

export function createDatabaseRoster({ authority, env = process.env, now = () => new Date() }) {
  const auth = () => (typeof authority === "function" ? authority() : authority);
  if (!auth() && typeof authority !== "function") throw new Error("The database roster needs a storage authority");
  const read = (work) => auth().read(work);
  const write = (work) => auth().write(work);

  async function record(tx, { action, actor, requestId, id, before, after, fields, source }) {
    const revisionId = randomBytes(8).toString("hex");
    const event = buildAuditEvent({
      action, outcome: "success", actor, ...(requestId ? { requestId } : {}), target: { type: "veterinarian", id },
      metadata: { source, collection: "veterinarians", fields },
    }, { boundClinicId: (await tx.getMeta("clinic_id")) ?? null, now: now(), protectedRevisionRef: revisionId });
    await tx.insertEvent(event, fingerprint({ operation: action, id, eventId: event.eventId }));
    await tx.insertRevision({
      revisionId, kind: ROSTER_REVISION_KIND, collection: "veterinarians", recordId: id, eventId: event.eventId,
      entry: { id: revisionId, at: event.timestamp, type: ROSTER_REVISION_KIND, actor: event.actor, target: event.target, fields,
        before: valuesOf(before), after: valuesOf(after), eventId: event.eventId },
    });
    return event;
  }

  const staffTaken = (rows, staffId, exceptId) => staffId !== null && rows.some((row) => row.staffId === staffId && row.id !== exceptId);

  return {
    durable: true,
    async list() { return (await read(async (tx) => await tx.listVeterinarians())).filter((row) => row.active).map(consumerView); },
    // #196: the same view read in the caller's open transaction, so a decision and its commit see one roster state.
    async listIn(tx) { return (await tx.listVeterinarians()).filter((row) => row.active).map(consumerView); },
    async get(id) {
      if (typeof id !== "string") return null;
      const row = await read(async (tx) => await tx.getVeterinarian(id));
      return row?.active ? consumerView(row) : null;
    },
    async listAll() { return (await read(async (tx) => await tx.listVeterinarians())).map(adminView); },

    async create(input, { actor, requestId } = {}) {
      const who = requireAdmin(actor);
      const fields = normalizeVeterinarianInput(input);
      checkStaffLink(fields.staffId, env);
      return write(async (tx) => {
        if (staffTaken(await tx.listVeterinarians(), fields.staffId)) throw new RosterError("That staffId is already linked to another veterinarian", 409);
        const at = now().toISOString();
        const row = { id: newVeterinarianId(), clinicId: (await tx.getMeta("clinic_id")) ?? null, ...fields, revision: 1, createdAt: at, updatedAt: at };
        buildAuditEvent({ action: ROSTER_ACTIONS.created, actor: who }, { boundClinicId: row.clinicId }); // clinic check before the row is written
        await tx.insertVeterinarian(row);
        await record(tx, { action: ROSTER_ACTIONS.created, actor: who, requestId, id: row.id, before: null, after: row, fields: ROSTER_FIELDS.filter((field) => row[field] !== null), source: "ui" });
        return adminView(row);
      });
    },

    async update(id, patch, { actor, requestId, expectedRevision } = {}) {
      const who = requireAdmin(actor);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new RosterValidationError("expectedRevision must be the revision you edited");
      if (typeof id !== "string") throw notFound();
      return write(async (tx) => {
        const boundClinicId = (await tx.getMeta("clinic_id")) ?? null;
        buildAuditEvent({ action: ROSTER_ACTIONS.updated, actor: who }, { boundClinicId }); // clinic check before reading the row
        const existing = await tx.getVeterinarian(id);
        if (!existing) throw notFound();
        const fields = normalizeVeterinarianInput(patch, { existing });
        if (existing.revision !== expectedRevision) throw new RosterError("This veterinarian was changed by someone else; reload and try again", 409);
        if (fields.staffId !== existing.staffId) checkStaffLink(fields.staffId, env);
        if (staffTaken(await tx.listVeterinarians(), fields.staffId, id)) throw new RosterError("That staffId is already linked to another veterinarian", 409);
        const changed = rosterChangeFields(existing, fields);
        if (changed.length === 0) return adminView(existing);
        const next = { ...existing, ...fields, revision: existing.revision + 1, updatedAt: now().toISOString() };
        if (!(await tx.updateVeterinarian(next, { expectedRevision }))) throw new RosterError("This veterinarian was changed by someone else; reload and try again", 409);
        const action = existing.active !== next.active ? (next.active ? ROSTER_ACTIONS.reactivated : ROSTER_ACTIONS.deactivated) : ROSTER_ACTIONS.updated;
        await record(tx, { action, actor: who, requestId, id, before: existing, after: next, fields: changed, source: "ui" });
        return adminView(next);
      });
    },

    // One-time import of agent-home/veterinarians.json (#138). Fail closed; never re-imports or overwrites.
    async importLegacy({ path, actor }) {
      const who = normalizeActor(actor);
      if (who.type !== "system") throw new RosterError("Only the service may import the legacy roster", 403);
      if (await read(async (tx) => await tx.getMeta(ROSTER_IMPORT_META)) !== null) return { status: "already_imported" };
      let source;
      try { source = await readFile(path); } catch (error) {
        if (error.code === "ENOENT") return { status: "no_source" };
        throw new RosterValidationError("The legacy veterinarian roster cannot be read");
      }
      const rows = parseLegacyRoster(source.toString("utf8"));
      return write(async (tx) => {
        if (await tx.getMeta(ROSTER_IMPORT_META) !== null) return { status: "already_imported" }; // another process won
        const existing = await tx.listVeterinarians();
        if (existing.some((row) => rows.some((vet) => vet.id === row.id || (vet.staffId && vet.staffId === row.staffId)))) {
          throw new RosterError("The legacy roster conflicts with veterinarians already in the database; nothing was imported", 409);
        }
        const clinicId = (await tx.getMeta("clinic_id")) ?? null;
        const at = now().toISOString();
        const event = buildAuditEvent({
          action: ROSTER_ACTIONS.imported, outcome: "success", actor: who, target: { type: "veterinarian" },
          scope: { collection: "veterinarians", recordIds: rows.slice(0, 100).map((vet) => vet.id), count: rows.length, truncated: rows.length > 100 },
          metadata: { source: "migration", collection: "veterinarians", count: rows.length },
        }, { boundClinicId: clinicId, now: now() });
        for (const vet of rows) await tx.insertVeterinarian({ ...vet, clinicId, revision: 1, createdAt: at, updatedAt: at });
        await tx.insertEvent(event, fingerprint({ operation: ROSTER_ACTIONS.imported, eventId: event.eventId }));
        await tx.setMeta(ROSTER_IMPORT_META, JSON.stringify({ sha256: createHash("sha256").update(source).digest("hex"), count: rows.length, at, eventId: event.eventId }));
        return { status: "imported", count: rows.length };
      });
    },
  };
}

// The process roster (lib/agentSession.js): the file roster until start() switches it to the database roster, so the
// process store, the approval gate and the HTTP routes all read the same roster.
export function createRosterSlot(initial) {
  let current = initial;
  const slot = {
    use(roster) { current = roster; },
    get current() { return current; },
    list: (...args) => current.list(...args),
    get: (...args) => current.get(...args),
  };
  for (const name of ["listAll", "create", "update", "importLegacy"]) slot[name] = (...args) => {
    if (typeof current[name] !== "function") return Promise.reject(new RosterError("Roster administration needs the database roster", 503));
    return current[name](...args);
  };
  Object.defineProperty(slot, "listSync", { get: () => (current.listSync ? () => current.listSync() : undefined) });
  Object.defineProperty(slot, "listIn", { get: () => (current.listIn ? (tx) => current.listIn(tx) : undefined) });
  return slot;
}
