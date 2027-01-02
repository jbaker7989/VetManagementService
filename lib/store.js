// Clinic data store for patients + visits (#15 transactional foundation).
//
// Authority: a durable transactional datastore behind the port in lib/storage/authorityPort.js
// (default: Node 24 node:sqlite, lib/storage/sqliteAuthority.js). Every clinical mutation, its
// protected before/after revision, its versioned audit event (lib/auditEvents.js) and its
// request-idempotency row commit in ONE transaction; a failure anywhere rolls all of them back.
//
// Collection JSON is legacy import input only, read solely by the explicit `npm run migrate:legacy-json`
// (#209, store.importLegacyJson); startup never reads it. scripts/export.js produces explicit exports.
// backups/changes.jsonl remains a compatibility revision projection written after commit.

import { agentRegistry } from "./agents/registry.js";
import { jobKey, recordEvents, STAFF_EVENT } from "./agents/events.js";
import {
  JOBS_TABLE, JOB_TTL_MS, RERUN_DUPLICATE_MS, RERUN_RECEIPTS_TABLE, RERUN_WRITER_BUDGET_MS, STALE_MS, checkJobPublication,
  draftIdForRun, draftSessionOf, matchesRerunReceipt, rerunPatch, rerunReceiptScope, sourceDigest, switchKey,
} from "./agents/jobRecords.js";
import { proposalFields, proposalInput, proposalTerminalInput, WORKFLOW_ACTIONS } from "./workflowAudit.js";
import { eachStateRow, stateRows } from "./storage/statePages.js";
import { agentDisabledError, agentKillSwitch, effectiveAgentState, enqueueStatus, readAgentState, switchPatch, validateSwitchChange } from "./agents/switches.js";
import { conversationSummary } from "./agentConversations.js";
import { detectCatalogFlags, matchingCatalogDiff, normalisePrescriber } from "./catalogFlags.js";
import path from "node:path";
import crypto from "node:crypto";
import { appendFileSync, constants, mkdirSync, promises as fs, readFileSync, renameSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import {
  METADATA_SOURCES, UNKNOWN_ACTOR, buildAuditEvent, changedFieldNames, fingerprint, normalizeActor,
  operationFingerprint, resolveEventClinic, validateAuditInput, validateToken,
} from "./auditEvents.js";
import { withoutPatientServerFields } from "./schema.js";
import { createBackups } from "./backups.js";
import { AuditValidationError, buildImportedAuditEvent } from "./auditEvents.js";
import { importEventId } from "./legacyClassification.js";
import { mapStrings, stripControlChars } from "./intake.js";
import { AmbiguousPatientError, MAX_PATIENT_MATCHES } from "./patientLookup.js";
import { logHiddenError } from "./publicError.js";
import { validateStoredCollection } from "./storedRecords.js";
import { assertAuthorityPort } from "./storage/authorityPort.js";
import { requestConflict, storageBusy, StorageError } from "./storage/errors.js";
import { cleanupLegacyRetention, retainLegacySources } from "./storage/legacyImport.js";
import { LegacyImportRefusal, decideLegacyImport } from "./legacyJsonImport.js";
import { createSqliteAuthority } from "./storage/sqliteAuthority.js";
import { createPatientPhotos, photosWithRecords, planPhotoRestore } from "./storage/patientPhotos.js";
import { LEASE_KINDS, holds, leaseStatus, validLeaseMs } from "./leases.js";
import { decideAssignment } from "./assignmentDecision.js";
import { applyOfficeCharge, costsError, totalOf } from "./billing.js";
import { clinicLocation, completePrescriptions, withoutServerFields, PrescriptionRecordError } from "./prescriptions.js";
import { deceasedPrescriptionError, isDeceased, PATIENT_DECEASED } from "./patientStatus.js";
import { extraLabelProblem } from "./extraLabel.js";
import { currentDrugCatalog } from "./rx/drugCatalog.js";
import { scheduleForEntry } from "./rx/dea.js";
import { GENESIS_HASH as CONTROLLED_GENESIS, controlledEntryProblems, controlledLogHash, controlledLogRow, filterControlledRows,
  normalizeNewMedications, verifyControlledLogChain } from "./controlledSubstances.js";
import { createVeterinarianRoster } from "./veterinarians.js";
import { intSetting } from "./envConfig.js";
import {
  CORRECTION_ACTIONS, PrescriptionCorrectionError, controlledCorrectionRow, controlledLogStatus, correctionLogEntryId, correctionSignOff,
  correctionTarget, findOriginalLogRow, parseCorrectionRequest, saveEvidence,
} from "./prescriptionCorrections.js";
import { MAX_ID_LOOKUP } from "./storage/authorityPort.js";
import {
  PRESCRIPTION_FORCE_ACTION, PRESCRIPTION_FORCE_REVISION, correctionLockRefusal, droppedPrescriptions, lockedCorrections, retentionRefusal,
  validateForceReason,
} from "./prescriptionRetention.js";
import {
  PRESCRIPTION_FORCE_SPECIES_ACTION, PRESCRIPTION_FORCE_SPECIES_REVISION, speciesChangeProblem, speciesRecoveryProblems, speciesRefusal,
} from "./speciesGuard.js";
import {
  VISIT_REVERT_PRESCRIPTION_ACTION, VISIT_REVERT_PRESCRIPTION_REVISION, orphanRefusal, referencingVisits, removalRefusal, removedMedications,
} from "./revertGuards.js";
import {
  AGENT_MESSAGE_ACTION, GENESIS_HASH, agentMessageHash, validateAgentMessage, verifyAgentMessageChain,
} from "./agentMessages.js";

export { StorageError } from "./storage/errors.js";

// #17 lease errors: generic messages, never an owner, path or clinic.
const leaseHeld = () => new StorageError("This operation is owned by another process", { code: "LEASE_HELD", status: 409 });
const leaseFenced = () => new StorageError("The workflow lease is no longer held", { code: "LEASE_FENCED", status: 409 });
const leaseInvalid = () => new StorageError("Invalid workflow lease", { code: "LEASE_INVALID", status: 400 });
const checkLeaseKey = (kind, key) => {
  if (!LEASE_KINDS.includes(kind)) throw leaseInvalid();
  validateToken(key, "lease");
};
// Throws unless the caller still holds exactly this lease, evaluated inside the current write transaction.
async function assertHolds(t, lease, now) {
  if (!lease || typeof lease !== "object") throw leaseInvalid();
  checkLeaseKey(lease.kind, lease.key);
  if (!holds(await t.getLease(lease.kind, lease.key), lease, now)) throw leaseFenced();
}
export { AUTHORITY_FILE, AUTHORITY_MARKER } from "./storage/sqliteAuthority.js";

// #24 assignment rejections keep the domain service's existing status codes and messages.
const assignmentRejected = (status, message) => Object.assign(new Error(message), { status, expose: true });

const CLINIC_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const COLLECTIONS = { patient: "patients", visit: "visits" };

const APPEND_ONLY_VISIT_FIELDS = Object.freeze(["medications", "treatmentLog"]);

// #34 (K3): an approved proposal saves only onto the record version it was based on. Nothing is saved on a mismatch.
export class ProposalConflictError extends Error {
  constructor() {
    super("This record changed since the proposal; review the current record. Nothing was saved.");
    this.name = "ProposalConflictError";
    this.code = "PROPOSAL_CONFLICT";
    this.status = 409;
  }
}
const REVISION_KINDS = ["legacy", "change", "revert"];

function nextId(records, prefix) {
  let max = 0;
  for (const r of records) {
    const m = /^[a-z]+-(\d+)$/i.exec(r.id || "");
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}-${String(max + 1).padStart(4, "0")}`;
}

const roundTrip = (value) => JSON.parse(JSON.stringify(value));

// findPatient's name rule: the pet name matches case-insensitively, and the owner name too when one is given.
// #88: also the in-transaction create check for a bulk upload row (baseVersion.match).
// #89 (validation V89-1): surrounding and repeated whitespace is ignored too, on both sides, so "Max " and "max" are
// the same name and a lookup cannot miss one of them and present the other as the only match.
const nameKey = (value) => value.trim().replace(/\s+/g, " ").toLowerCase();
export function patientMatches(patient, { name, ownerName }) {
  return typeof patient?.name === "string" && typeof name === "string" && nameKey(name) !== "" && nameKey(patient.name) === nameKey(name) &&
    (!ownerName || nameKey(typeof patient.owner?.name === "string" ? patient.owner.name : "") === nameKey(String(ownerName)));
}

export { AmbiguousPatientError, MAX_PATIENT_MATCHES };

// Every patient matching the name rule, in store order, at most `limit`.
function matchPatients(patients, { name, ownerName }, limit = MAX_PATIENT_MATCHES) {
  const matches = [];
  if (!name) return matches;
  for (const patient of patients) {
    if (matches.length >= limit) break;
    if (patientMatches(patient, { name, ownerName })) matches.push(patient);
  }
  return matches;
}

// The one patient a name lookup means: null for none, the record for one, and AmbiguousPatientError for several.
function onlyMatch(patients, query) {
  const matches = matchPatients(patients, query);
  if (matches.length > 1) throw new AmbiguousPatientError(matches.length);
  return matches[0] ?? null;
}

function applyPatient(patients, fields, now) {
  if (fields.id) {
    const existing = patients.find((p) => p.id === fields.id);
    if (!existing) throw Object.assign(new Error(`No patient with id ${fields.id}`), { expose: true }); // #87: names only the id sent
    const record = { ...existing, ...fields, owner: { ...existing.owner, ...(fields.owner || {}) } };
    if (Object.hasOwn(fields, "weightKg")) {
      record.weightRecordedAt = fields.weightKg == null ? null : now;
    }
    record.updatedAt = now;
    if (Object.prototype.hasOwnProperty.call(fields, "isActive")) {
      record.deathDate = fields.isActive ? null : fields.deathDate || now;
    }
    return { before: existing, record };
  }
  return {
    before: null,
    record: {
      id: nextId(patients, "p"),
      name: fields.name,
      species: fields.species,
      breed: fields.breed ?? "mixed/unknown",
      sex: fields.sex ?? "unknown",
      neutered: fields.neutered ?? false,
      dateOfBirth: fields.dateOfBirth ?? null,
      approximateAge: fields.approximateAge ?? null,
      weightKg: fields.weightKg ?? null,
      weightRecordedAt: fields.weightKg == null ? null : now,
      distinguishingCharacteristics: fields.distinguishingCharacteristics ?? null,
      owner: {
        name: fields.owner?.name ?? null,
        phone: fields.owner?.phone ?? null,
        email: fields.owner?.email ?? null,
        address: fields.owner?.address ?? null,
      },
      createdAt: now,
      updatedAt: now,
      isActive: true,
      deathDate: null,
    },
  };
}

// #138: the active catalog version (database in a running service).
const scheduleOf = (entry) => scheduleForEntry(entry, { catalog: currentDrugCatalog() });

// #51 MA-09 (lib/controlledSubstances.js): completed NEW entries in; each scheduled one comes back with the
// server-set deaSchedule and deaRegistration, or the whole change is refused naming everything that is missing.
// approval is the trusted controlledApproval context; requireApproval is false only for the read-only pre-check.
function completeControlled(medications, { vets, approval, now, requireApproval = true }) {
  const problems = [];
  const completed = medications.map((entry) => {
    const schedule = scheduleOf(entry);
    if (!schedule) return entry;
    const vet = vets?.find((v) => v.name === entry.prescribedBy) ?? null;
    problems.push(...controlledEntryProblems(entry, { schedule, vet, date: now.slice(0, 10), approval, requireApproval }));
    return { ...entry, deaSchedule: schedule, deaRegistration: vet?.deaRegistration };
  });
  if (problems.length) throw new PrescriptionRecordError(`Controlled-substance record incomplete: ${problems.join("; ")}. Nothing was saved.`);
  return completed;
}

// The patient a visit change's new prescriptions belong to: the post-update patient, so a change that also
// reassigns the visit is checked (food-animal rules) and completed (owner name) against the patient it is saved for.
const effectivePatientId = (fields, existing) => fields.patientId ?? existing?.patientId ?? null;
// Extra-label entries a visit change must satisfy for its effective patient: the new entries, plus the visit's
// existing extra-label entries when the change moves the visit to another patient (a food-animal destination
// needs their withdrawal time too). Existing entries are never rewritten; the move is refused instead.
function extraLabelEntries(fields, existing) {
  const moved = Boolean(existing) && effectivePatientId(fields, existing) !== existing.patientId;
  return [...(moved ? (existing.medications ?? []).filter((entry) => entry?.extraLabel === true) : []), ...(fields.medications ?? [])];
}

// rx (visits only): { patientOf(id), vets, vetNames, location, approval } for completing new prescription records.
async function applyVisit(visits, fields, now, rx) {
  let controlled = [];
  const current = fields.id ? visits.find((v) => v.id === fields.id) : null;
  const checked = extraLabelEntries(fields, current);
  if (checked.length) {
    const patientId = effectivePatientId(fields, current);
    const extraLabel = extraLabelProblem(checked, { species: patientId ? (await rx?.patientOf(patientId))?.species : null });
    if (extraLabel) throw new PrescriptionRecordError(extraLabel);
  }
  if (fields.medications?.length) {
    const existing = current;
    const patientId = effectivePatientId(fields, existing);
    const patient = patientId ? await rx?.patientOf(patientId) : null;
    // #74: no NEW prescription for a deceased patient, on every write path; recorded entries are untouched.
    if (isDeceased(patient)) throw deceasedPrescriptionError();
    const completed = completeControlled(completePrescriptions(normalizeNewMedications(withoutServerFields(fields.medications)), {
      patient,
      assignedVeterinarian: fields.assignedVeterinarian ?? existing?.assignedVeterinarian ?? null,
      vetNames: rx?.vetNames ?? null, vets: rx?.vets ?? undefined, location: rx?.location ?? null, now,
      pinnedPrescriberId: rx?.pinnedPrescriberId,
    }), { vets: rx?.vets ?? null, approval: rx?.approval ?? null, now });
    controlled = completed.filter((entry) => entry.deaSchedule);
    fields = { ...fields, medications: completed };
  }
  // Office charge (#27) is applied only when costs are written, so untouched
  // bills (including pre-#27 ones) are never backfilled.
  const costsProblem = fields.costs ? costsError(fields.costs) : null;
  // #87: list-level problems are fixed text; a line problem quotes the caller's item text, so it stays hidden.
  if (costsProblem) throw Object.assign(new Error(costsProblem), { expose: !/^(Cost amount|Discount ")/.test(costsProblem) });
  const costs = fields.costs ? applyOfficeCharge(fields.costs) : undefined;
  const totalCost = costs ? totalOf(costs) : undefined;
  if (totalCost < 0) throw Object.assign(new Error("Bill total must be at least 0; credit balances are not allowed. Nothing was saved."), { expose: true });
  if (fields.id) {
    const existing = visits.find((v) => v.id === fields.id);
    if (!existing) throw Object.assign(new Error(`No visit with id ${fields.id}`), { expose: true }); // #87: names only the id sent
    const record = {
      ...existing,
      ...fields,
      treatmentLog: fields.treatmentLog ? [...(existing.treatmentLog || []), ...fields.treatmentLog] : existing.treatmentLog,
      medications: fields.medications ? [...(existing.medications || []), ...fields.medications] : existing.medications,
      // #196: append-only like medications; only correctPrescription supplies it (mutate strips it from other input).
      prescriptionCorrections: fields.prescriptionCorrections
        ? [...(existing.prescriptionCorrections || []), ...fields.prescriptionCorrections] : existing.prescriptionCorrections,
      costs: costs ?? existing.costs,
      totalCost: totalCost ?? existing.totalCost,
      followUp: fields.followUp ? { ...existing.followUp, ...fields.followUp } : existing.followUp,
    };
    record.updatedAt = now;
    return { before: existing, record, controlled };
  }
  return {
    before: null,
    controlled,
    record: {
      id: nextId(visits, "v"),
      patientId: fields.patientId,
      intakeType: fields.intakeType ?? "walk-in",
      scheduledAt: fields.scheduledAt ?? null,
      checkedInAt: fields.checkedInAt ?? now,
      assignedVeterinarian: fields.assignedVeterinarian ?? null,
      reasonForVisit: fields.reasonForVisit ?? null,
      diagnosis: fields.diagnosis ?? null,
      status: fields.status ?? "checked-in",
      treatmentLog: fields.treatmentLog ?? [],
      medications: fields.medications ?? [],
      costs: costs ?? [],
      totalCost: totalCost ?? 0,
      followUp: fields.followUp ?? { scheduled: false, date: null, reason: null },
      createdAt: now,
      updatedAt: now,
    },
  };
}

const APPLY = { patient: applyPatient, visit: applyVisit };
const SAVE_EVIDENCE_PAGE = 200;
const SAVE_EVIDENCE_PAGES = 10;
const withoutCorrections = (fields) => {
  if (!fields || typeof fields !== "object" || !Object.hasOwn(fields, "prescriptionCorrections")) return fields;
  const { prescriptionCorrections: _ignored, ...rest } = fields;
  return rest;
};

// Mutation context comes from trusted server code only (never request payloads).
function normalizeContext(context = {}) {
  const { source, sessionId, actor, initiator, reviewer, requestId, causationId, runId, controlledApproval } = context ?? {};
  return {
    source: typeof source === "string" ? source : "unknown",
    sessionId: sessionId ?? null,
    hasActor: Boolean(actor),
    actor: normalizeActor(actor),
    initiator: initiator ? normalizeActor(initiator, "initiator") : undefined,
    reviewer: reviewer ? normalizeActor(reviewer, "reviewer") : undefined,
    requestId: requestId === undefined || requestId === null ? crypto.randomUUID() : validateToken(requestId, "requestId"),
    causationId: causationId === undefined || causationId === null ? undefined : validateToken(causationId, "causationId"),
    runId: runId === undefined || runId === null ? undefined : validateToken(runId, "runId"),
    lease: context?.lease ?? undefined,
    controlledApproval: trustedControlledApproval(controlledApproval),
    baseVersion: trustedBaseVersion(context?.baseVersion),
  };
}

// #34 (K3): set only by the approval gate's own apply context. { collection, id, updatedAt } for an update, { collection, id: null }
// for a new record. A malformed value is refused rather than ignored, so a proposal can never skip its version check.
// #151: an update also carries revisionSeq, the record's latest protected revision sequence when the proposal was read.
// It changes on every save and on every whole-state restore, so a second edit or a restore in the same millisecond
// (same updatedAt) is still caught. Rows stored
// before #151 have no revisionSeq and keep comparing by updatedAt alone.
function trustedBaseVersion(value) {
  if (value === undefined || value === null) return undefined;
  const malformed = () => { throw new Error("Invalid baseVersion"); };
  if (typeof value !== "object" || !Object.values(COLLECTIONS).includes(value.collection)) malformed();
  if (value.id === null) {
    // #88: a bulk upload create may carry the pet + owner name it was planned under; it is refused if that patient now exists.
    if (value.match === undefined) return Object.freeze({ collection: value.collection, id: null });
    const { name, ownerName } = value.match ?? {};
    if (value.collection !== "patients" || typeof name !== "string" || !name || typeof ownerName !== "string" || !ownerName) malformed();
    return Object.freeze({ collection: value.collection, id: null, match: Object.freeze({ name, ownerName }) });
  }
  if (typeof value.id !== "string" || !value.id || !(value.updatedAt === null || typeof value.updatedAt === "string")) malformed();
  if (value.digest !== undefined || value.fields !== undefined) {
    if (typeof value.digest !== "string" || !/^[0-9a-f]{64}$/.test(value.digest) || !Array.isArray(value.fields) || !value.fields.length || value.fields.some((field) => typeof field !== "string")) malformed();
    return Object.freeze({ collection: value.collection, id: value.id, updatedAt: value.updatedAt, digest: value.digest, fields: Object.freeze([...value.fields]) });
  }
  if (value.revisionSeq === undefined) return Object.freeze({ collection: value.collection, id: value.id, updatedAt: value.updatedAt });
  if (!Number.isSafeInteger(value.revisionSeq) || value.revisionSeq < 0) malformed();
  return Object.freeze({ collection: value.collection, id: value.id, updatedAt: value.updatedAt, revisionSeq: value.revisionSeq });
}

// #51: set only by the approval gate's own apply context (never request or tool input). Anything malformed is no approval.
function trustedControlledApproval(value) {
  if (!value || typeof value !== "object" || value.prescriberOnly !== true || typeof value.prescribedBy !== "string" || !value.prescribedBy.trim()) return null;
  try { validateToken(value.approvedBy, "approvedBy"); } catch { return null; }
  return Object.freeze({ prescriberOnly: true, prescribedBy: value.prescribedBy, approvedBy: value.approvedBy });
}

const metadataSource = (source) => (METADATA_SOURCES.includes(source) ? source : "unknown");

function validateState({ patients, visits }) {
  for (const [name, records] of [["patients", patients], ["visits", visits]]) {
    validateStoredCollection(name, records);
    if (new Set(records.map(({ id }) => id)).size !== records.length) throw new Error(`Invalid ${name} collection`);
  }
}

// options.hooks.beforeCommit / afterCommit are fault-injection seams for crash-window tests only.
// options.authority accepts another implementation of the authority port (for example managed SQL).
export function createStore({
  patientsPath, visitsPath, hooks = {}, authority: providedAuthority, maxChanges, waitForSqliteSetup,
  veterinarians = createVeterinarianRoster(), clinicLocation: configuredLocation,
  agentKillSwitch: killSwitchOf = () => agentKillSwitch(process.env), // #58: tests pin it; otherwise the environment
} = {}) {
  // Tests and tools may pin the location; otherwise it is read from the environment on each prescription write.
  const locationOf = () => configuredLocation !== undefined ? configuredLocation : clinicLocation(process.env);
  const directory = path.dirname(patientsPath);
  const backupDir = path.join(directory, "backups");
  const changesPath = path.join(backupDir, "changes.jsonl");
  const olderChangesPath = path.join(backupDir, "changes.1.jsonl");
  const changeLimit = maxChanges ?? intSetting(process.env, "BACKUP_MAX_CHANGES");

  const bindingInvalid = (cause) => new StorageError("Clinic storage unavailable", { code: "CLINIC_BINDING_INVALID", cause });
  const validateClinic = (value) => {
    if (value !== null && (typeof value !== "string" || !CLINIC_PATTERN.test(value))) throw bindingInvalid();
    return value;
  };
  const boundClinic = async (t) => t ? validateClinic(await t.getMeta("clinic_id")) : (await getClinicBinding()).authorityClinicId;
  const systemActor = async (id, t) => normalizeActor({ type: "system", id, clinicId: await boundClinic(t), role: "service" });
  const photoLinkConflict = () => new StorageError("Detach active photos before changing the photo's patient or visit", { code: "PHOTO_LINK_CONFLICT", status: 409 });

  // Runs inside a write transaction so concurrent processes project in commit order.
  async function project(t) {
    const projected = Number((await t.getMeta("projected_revision_seq")) ?? 0);
    const pending = await t.listRevisions({ kinds: ["change", "revert"], afterSeq: projected });
    if (pending.length) {
      mkdirSync(backupDir, { recursive: true });
      for (const { entry } of pending) {
        let lines = 0;
        try {
          lines = readFileSync(changesPath, "utf8").split("\n").filter(Boolean).length;
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
        // Rotation only trims the compatibility export; authoritative revisions and events stay in the datastore.
        if (lines >= changeLimit) renameSync(changesPath, olderChangesPath);
        appendFileSync(changesPath, JSON.stringify(entry) + "\n", "utf8");
      }
    }
    await t.setMeta("projected_revision_seq", await t.maxRevisionSeq());
  }

  // #209: a new database starts empty. Startup reads no legacy file, so this records the zero-count cutover (empty
  // ledger) that an empty legacy volume always recorded. store.importLegacyJson runs importInto for a real source.
  const NO_LEGACY = Object.freeze({ patients: [], visits: [], changes: [], files: [] });
  const migrate = (t) => importInto(t, NO_LEGACY, null, new Date());

  // The #15 cutover body: collections, legacy revisions, one storage.migrate event and the ledger, in the caller's
  // transaction. `retained` is the folder already holding the verified source copies (or null).
  async function importInto(t, legacy, retained, now) {
    await t.replaceCollection("patients", legacy.patients);
    await t.replaceCollection("visits", legacy.visits);
    for (const entry of legacy.changes) {
      await t.insertRevision({ revisionId: entry.id, kind: "legacy", collection: COLLECTIONS[entry.type] ?? null, recordId: typeof entry.recordId === "string" ? entry.recordId : null, entry });
    }
    const event = buildAuditEvent({
      action: "storage.migrate", outcome: "success", actor: await systemActor("storage-migration", t),
      target: { type: "storage", id: "legacy-json" },
      metadata: { patientCount: legacy.patients.length, visitCount: legacy.visits.length, changeCount: legacy.changes.length, source: "migration" },
    }, { boundClinicId: await boundClinic(t), now });
    await t.insertEvent(event, fingerprint({ action: event.action, requestId: event.requestId }));
    await t.setMeta("migration_cutoff", now.toISOString());
    await t.setMeta("migration_provenance", JSON.stringify({
      sources: legacy.files.map(({ name, sha256, size }) => ({ name, sha256, size })),
      retained: retained ? path.basename(retained) : null,
      patientCount: legacy.patients.length, visitCount: legacy.visits.length, changeCount: legacy.changes.length,
      eventId: event.eventId,
    }));
    // Legacy change lines stay in the source's changes.jsonl and the retained copy; the compatibility projection
    // appends only newer revisions.
    await t.setMeta("projected_revision_seq", await t.maxRevisionSeq());
  }

  const authority = assertAuthorityPort(providedAuthority ?? createSqliteAuthority({
    directory,
    waitForSetup: waitForSqliteSetup,
    loadLegacy: async () => NO_LEGACY, // #209: never reads patients.json, visits.json, change logs or .clinic-id
    migrate,
    onReady: () => authority.writeDuringOpen(async (t) => { await rebuildAgentConversations(t); await project(t); }),
  }));

  async function projectSafely() {
    try {
      await authority.write(project);
    } catch (error) {
      // The mutation is committed; only the compatibility export lags. It is repaired on the next write or restart.
      logHiddenError(error, { context: "storage: compatibility projection deferred", log: console.error });
    }
  }

  const readRecords = async (t) => ({ patients: await t.listRecords("patients"), visits: await t.listRecords("visits") });
  const readState = () => authority.read(async (t) => {
    await boundClinic(t);
    return await readRecords(t);
  });
  async function readSnapshotState(t, records) {
    const state = records ?? await readRecords(t);
    const clinicId = await boundClinic(t);
    if (clinicId === null) return state;
    const photos = photosWithRecords(await t.listPhotoAttachments(clinicId), state);
    return { ...state, clinicId, photos };
  }

  let api;
  const backups = createBackups({ patientsPath, visitsPath, dir: backupDir, authority,
    store: { readSnapshotState, restoreState, revertChange, listChanges } });
  const photoOperations = createPatientPhotos({ authority, boundClinic, hooks });

  async function bindClinic(clinicId) {
    if (path.dirname(patientsPath) !== path.dirname(visitsPath) || typeof clinicId !== "string" || !CLINIC_PATTERN.test(clinicId)) {
      throw new Error("Invalid clinic storage binding");
    }
    await authority.write(async (t) => {
      const recorded = await t.getMeta("clinic_id");
      if (recorded !== null && recorded !== clinicId) throw new Error("Clinic storage binding does not match configured clinic");
      await t.setMeta("clinic_id", clinicId);
    });
  }

  // K2: meta is the binding authority. #209: it is the only one; a legacy `.clinic-id` marker is read solely by the
  // explicit import (store.importLegacyJson), never here.
  async function getClinicBinding() {
    const authorityClinicId = await authority.read(async (t) => validateClinic(await t.getMeta("clinic_id")));
    return { markerClinicId: null, authorityClinicId, bound: authorityClinicId !== null };
  }

  // #209 DEP-04: the one-time import of an explicitly read legacy source (lib/storage/legacyImport.js
  // readLegacySource), from `npm run migrate:legacy-json` only. The decision (lib/legacyJsonImport.js) is made inside
  // the write transaction, so a concurrent importer or app write cannot slip between check and commit. Refusals throw
  // LegacyImportRefusal with nothing written. The verified source copy is made before the commit and removed again
  // if the commit fails, so a retry starts clean.
  async function importLegacyJson(source, { clinicId: configuredClinicId = null, dryRun = false } = {}) {
    if (configuredClinicId !== null) validateClinic(configuredClinicId);
    const counts = { patientCount: source.patients.length, visitCount: source.visits.length, changeCount: source.changes.length };
    const sources = source.files.map(({ name, sha256, size }) => ({ name, sha256, size }));
    const decide = async (t) => {
      const provenance = await t.getMeta("migration_provenance");
      const decision = decideLegacyImport({
        source, configuredClinicId,
        target: {
          patientCount: (await t.listRecords("patients")).length, visitCount: (await t.listRecords("visits")).length,
          revisionCount: Number(await t.maxRevisionSeq()), boundClinicId: validateClinic(await t.getMeta("clinic_id")),
          provenance: provenance === null ? null : JSON.parse(provenance),
        },
      });
      if (decision.action === "refuse") throw new LegacyImportRefusal(decision.code);
      return decision;
    };
    const first = await authority.read(decide);
    if (first.action === "already_imported") return { outcome: "already_imported", ...counts, sources };
    if (dryRun) return { outcome: "would_import", ...counts, sources };
    const now = new Date();
    const retained = await retainLegacySources(source.files, backupDir, now.toISOString().replace(/:/g, "-"));
    let result;
    try {
      result = await authority.write(async (t) => {
        const decision = await decide(t);
        if (decision.action === "already_imported") return "already_imported"; // another importer committed first
        if (decision.clinicId !== null && (await t.getMeta("clinic_id")) === null) await t.setMeta("clinic_id", decision.clinicId);
        await importInto(t, source, retained, now);
        return "imported";
      }, hooks);
    } catch (error) {
      // Remove this attempt's copy only after a known rollback. If the ledger names it, the commit happened (for
      // example an afterCommit failure); if the ledger cannot be read, the outcome is ambiguous. Both keep it.
      if (retained) {
        const committed = await authority.read(async (t) => JSON.parse((await t.getMeta("migration_provenance")) ?? "null")?.retained)
          .then((name) => name === path.basename(retained), () => true);
        if (!committed) await cleanupLegacyRetention(retained, { primaryError: error });
      }
      throw error;
    }
    if (result === "already_imported" && retained) await cleanupLegacyRetention(retained);
    return { outcome: result, ...counts, sources };
  }

  const listPatients = () => authority.read(async (t) => (await t.listRecords("patients")));
  const listVisits = () => authority.read(async (t) => (await t.listRecords("visits")));

  async function checkReady() {
    const state = await readState();
    validateState(state);
    await getClinicBinding();
    await authority.read(async (t) => { await t.quickCheck(); });
    await authority.probeWrite();
    for (const dir of new Set([path.dirname(patientsPath), path.dirname(visitsPath)])) {
      if (!(await fs.stat(dir)).isDirectory()) throw new Error("Invalid clinic storage directory");
      await fs.access(dir, constants.W_OK | constants.X_OK);
    }
    try {
      if (!(await fs.stat(backupDir)).isDirectory()) throw new Error("Invalid backup storage directory");
      await fs.access(backupDir, constants.W_OK | constants.X_OK);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  // #89: a name that matches several patients throws AmbiguousPatientError; use findPatients to list them.
  async function findPatient({ id, name, ownerName }) {
    if (id) return authority.read(async (t) => (await t.getRecord("patients", id)));
    if (name) return onlyMatch(await listPatients(), { name, ownerName });
    return null;
  }

  // #89: every patient matching the name rule (findPatient's), capped at MAX_PATIENT_MATCHES.
  async function findPatients({ name, ownerName } = {}) {
    return name ? matchPatients(await listPatients(), { name, ownerName }) : [];
  }

  // #151: a record and its latest protected revision sequence from ONE read, so no save can land between the two.
  // query is { id }, or for patients { name, ownerName } (findPatient's name rule). revisionSeq is 0 for a record
  // saved before the revision log existed (imported or seeded); its next save writes a revision and moves it.
  // #89: a name matching several patients throws AmbiguousPatientError, so an approval never binds to an arbitrary one.
  async function findVersion(collection, { id, name, ownerName } = {}) {
    if (!Object.values(COLLECTIONS).includes(collection)) throw new TypeError("Unknown collection");
    return authority.read(async (t) => {
      const record = id ? await t.getRecord(collection, id)
        : collection === "patients" && name ? onlyMatch(await t.listRecords(collection), { name, ownerName })
        : null;
      return record ? { record, revisionSeq: await t.latestRevisionSeq(collection, record.id) } : null;
    });
  }

  async function replay(t, request, requestFingerprint) {
    if (request.fingerprint !== requestFingerprint) throw requestConflict();
    return { record: request.result, event: await t.getEvent(request.eventId), replayed: true };
  }

  // Commits the record change, its protected revision, its audit event and the request row atomically.
  async function mutate(type, input, context) {
    const ctx = normalizeContext(context);
    const sanitized = mapStrings(input, stripControlChars);
    // #196: correction records are written only by correctPrescription, never through an ordinary visit change.
    const fields = type === "patient" ? withoutPatientServerFields(sanitized) : withoutCorrections(sanitized);
    // FDA prescription records (lib/prescriptions.js): the roster is read before the transaction; an unreadable
    // roster is passed as null so the change is refused with a clear reason instead of saving an incomplete record.
    const vets = type === "visit" && fields?.medications?.length ? await veterinarians.list().catch(() => null) : null;
    const rx = type === "visit" && fields?.medications?.length
      ? { vets, vetNames: vets?.map((v) => v.name) ?? null, location: locationOf(), approval: ctx.controlledApproval }
      : null;
    // Trusted identities must match the bound clinic BEFORE any replay can return a stored result.
    const clinicId = resolveEventClinic({ boundClinicId: await boundClinic(), actor: ctx.actor, initiator: ctx.initiator, reviewer: ctx.reviewer });
    const requestFingerprint = operationFingerprint({
      operation: `${type}.upsert`, input: fields, actor: ctx.actor, initiator: ctx.initiator, reviewer: ctx.reviewer, clinicId,
    });

    const prior = await authority.read(async (t) => {
      const request = await t.getRequest(ctx.requestId);
      return request && (await replay(t, request, requestFingerprint));
    });
    if (prior) return prior;

    const result = await authority.write(async (t) => {
      const request = await t.getRequest(ctx.requestId); // re-checked under the write lock (cross-process retries)
      if (request) return await replay(t, request, requestFingerprint);
      const now = new Date();
      if (ctx.lease) await assertHolds(t, ctx.lease, await t.now()); // a fenced run never commits a change (#178: on the transaction's clock)
      return await commitChangeIn(t, type, fields, ctx, requestFingerprint, now, rx);
    }, hooks);
    if (!result.replayed) await projectSafely();
    return result;
  }

  // Inside an open write transaction: applies one record change and writes its protected revision, its audit
  // event and its request row. Shared by mutate() and assignOpenVisit() so both commit identical evidence.
  async function commitChangeIn(t, type, fields, ctx, requestFingerprint, now, rx = null, action = null) {
    const collection = COLLECTIONS[type];
    // #34 (K3): the version check runs first, in this same transaction, so a stale approval commits nothing.
    // A visit proposal that only appends (medications, treatmentLog) cannot overwrite a newer edit, so it skips the
    // comparison; its prescriber, extra-label and controlled-substance checks still run against the current record below.
    const appendOnly = type === "visit" && Object.keys(fields).some((key) => key !== "id") &&
      Object.keys(fields).every((key) => key === "id" || APPEND_ONLY_VISIT_FIELDS.includes(key));
    if (ctx.baseVersion && !appendOnly) {
      const base = ctx.baseVersion;
      const current = base.id === null ? null : await t.getRecord(collection, base.id);
      // A record that is missing now is refused below as "No <type> with id" (nothing is saved either way).
      // #151: when the base carries a revision sequence it must also match the record's latest one (both are compared).
      if (base.collection !== collection || base.id !== (fields.id ?? null) ||
        (current && (base.digest ? sourceDigest(current, base.fields) !== base.digest
          : (current.updatedAt ?? null) !== base.updatedAt ||
            (base.revisionSeq !== undefined && await t.latestRevisionSeq(collection, base.id) !== base.revisionSeq)))) throw new ProposalConflictError();
      // #88: writes are serialized on both adapters, so no other create can land between this check and the insert.
      if (base.match && (await t.listRecords(collection)).some((patient) => patientMatches(patient, base.match))) throw new ProposalConflictError();
    }
    // Visits always get the trusted patient lookup: a move-only change ({ id, patientId }) re-checks the visit's
    // extra-label entries against the destination patient, exactly as the prescriptionProblem preflight does.
    const prescriptions = rx || type === "visit" ? { ...rx, patientOf: async (id) => await t.getRecord("patients", id) } : null;
    if (type === "patient" && fields.id) {
      const species = speciesChangeProblem(await t.getRecord("patients", fields.id), fields, await t.listRecords("visits"));
      if (species) throw new PrescriptionRecordError(species);
    }
    const { before, record: draft, controlled = [] } = await APPLY[type](await t.listRecords(collection), fields, now.toISOString(), prescriptions);
    const record = roundTrip(draft);
    validateStoredCollection(collection, [record]);
    if (type === "visit" && before && before.patientId !== record.patientId) {
      const clinicId = await boundClinic(t);
      if (clinicId && (await t.listPhotoAttachments(clinicId, { visitId: record.id })).length) throw photoLinkConflict();
    }
    const revisionId = crypto.randomBytes(8).toString("hex");
    const names = changedFieldNames(before, record).filter((name) => !["updatedAt", "createdAt"].includes(name));
    const event = buildAuditEvent({
      action: action ?? `${type}.${before ? "update" : "create"}`, outcome: "success", actor: ctx.actor,
      ...(ctx.initiator ? { initiator: ctx.initiator } : {}), ...(ctx.reviewer ? { reviewer: ctx.reviewer } : {}),
      target: { type, id: record.id }, requestId: ctx.requestId,
      ...(ctx.causationId ? { causationId: ctx.causationId } : {}), ...(ctx.runId ? { runId: ctx.runId } : {}),
      metadata: { fields: names, fieldCount: names.length, source: metadataSource(ctx.source) },
    }, { boundClinicId: await boundClinic(t), now, protectedRevisionRef: revisionId });
    await t.putRecord(collection, record);
    const committed = await t.insertEvent(event, requestFingerprint);
    // MA-15: the jobs this change causes commit with it, or not at all. #58 MA-16: an off (or killed) agent's event is
    // kept as skipped and a paused agent's is held; the switch is read in this same transaction.
    // #57 (AC1): one row per (event, agent), keyed by this change's audit event; an existing row is never overwritten
    // (writes are serialized on both adapters, so the check and the insert cannot interleave with another writer).
    const killSwitch = killSwitchOf();
    for (const trigger of recordEvents(type, before, record)) {
      for (const agentId of agentRegistry.ids.filter((id) => agentRegistry.get(id).triggers.includes(trigger))) {
        const id = jobKey(event.eventId, trigger, agentId);
        if (await t.getState(JOBS_TABLE, id)) continue;
        const { owner, status, reason } = enqueueStatus(effectiveAgentState(await t.getMeta(switchKey(agentId)), { killSwitch }));
        const queuedAt = await t.now(); // #178: claims compare nextAt on the transaction's clock
        await t.putState(JOBS_TABLE, { id, owner: owner ?? record.id, expiresAt: queuedAt + JOB_TTL_MS,
          data: { agentId, event: trigger, visitId: record.id, status, ...(reason ? { reason } : {}), ...(status === "held" ? { heldFrom: "queued" } : {}), attempts: 0,
            queuedAt, nextAt: queuedAt, causationId: event.eventId } });
      }
    }
    await t.insertRevision({
      revisionId, kind: "change", collection, recordId: record.id, eventId: event.eventId,
      entry: {
        id: revisionId, at: event.timestamp, source: ctx.source, sessionId: ctx.sessionId,
        actor: ctx.hasActor ? ctx.actor : UNKNOWN_ACTOR, ...(!ctx.hasActor ? { attribution: "unknown" } : {}),
        ...(ctx.initiator ? { initiator: ctx.initiator } : {}), ...(ctx.reviewer ? { reviewer: ctx.reviewer } : {}),
        type, recordId: record.id, before, after: record, eventId: event.eventId, requestId: ctx.requestId,
      },
    });
    await t.putRequest({ requestId: ctx.requestId, fingerprint: requestFingerprint, result: record, eventId: event.eventId, createdAt: event.timestamp });
    // #51 K4: one chained log row per scheduled entry, in this same transaction; a failure rolls the whole change back.
    let prevHash = controlled.length ? (await t.lastControlledSubstanceHash()) ?? CONTROLLED_GENESIS : null;
    for (const entry of controlled) {
      const row = { ...controlledLogRow({ entry, visit: record, approvedBy: ctx.controlledApproval.approvedBy, eventId: event.eventId }), prev_hash: prevHash };
      row.hash = controlledLogHash(prevHash, row);
      hooks.beforeControlledSubstanceLog?.(row);
      await t.insertControlledSubstance(row);
      prevHash = row.hash;
    }
    return { record, event: committed, replayed: false };
  }

  // #24: the whole check-in assignment (open-visit read, select, create-or-update, revision, audit event and
  // request row) runs in ONE authority write transaction, so it is linearized across processes by the
  // authority's write lock (SQLite BEGIN IMMEDIATE). input = { patientId, veterinarianId, assignedVeterinarian,
  // reasonForVisit }; the caller resolves the roster name. Rejections (404/400) roll back and change nothing.
  // hooks.assignmentRead is a test-only scheduling seam (createStore options, never request input).
  async function assignOpenVisit(input, context = {}) {
    const ctx = normalizeContext(context);
    const fields = mapStrings({
      patientId: input?.patientId, veterinarianId: input?.veterinarianId ?? null,
      assignedVeterinarian: input?.assignedVeterinarian ?? null, reasonForVisit: input?.reasonForVisit,
    }, stripControlChars);
    if (typeof fields.patientId !== "string" || !fields.patientId) throw assignmentRejected(404, "Patient not found");
    const clinicId = resolveEventClinic({ boundClinicId: await boundClinic(), actor: ctx.actor, initiator: ctx.initiator, reviewer: ctx.reviewer });
    const requestFingerprint = operationFingerprint({
      operation: "visit.assign", input: fields, actor: ctx.actor, initiator: ctx.initiator, reviewer: ctx.reviewer, clinicId,
    });

    const prior = await authority.read(async (t) => {
      const request = await t.getRequest(ctx.requestId);
      return request && (await replay(t, request, requestFingerprint));
    });
    if (prior) return prior;

    const result = await authority.write(async (t) => {
      const request = await t.getRequest(ctx.requestId); // re-checked under the write lock (cross-process retries)
      if (request) return await replay(t, request, requestFingerprint);
      if (!(await t.getRecord("patients", fields.patientId))) throw assignmentRejected(404, "Patient not found");
      const visits = await t.listRecords("visits");
      await hooks.assignmentRead?.(visits);
      const now = new Date();
      if (ctx.lease) await assertHolds(t, ctx.lease, await t.now()); // a fenced run never commits a change (#178: on the transaction's clock)
      const decision = decideAssignment({ visits, ...fields });
      if (decision.kind === "reject") throw assignmentRejected(decision.status, decision.message);
      return await commitChangeIn(t, "visit", decision.fields, ctx, requestFingerprint, now);
    }, hooks);
    if (!result.replayed) await projectSafely();
    return result;
  }

  // Compare under the same write lock as the timestamp, revision and audit event: an old
  // form cannot overwrite a weight changed by another member of staff.
  async function confirmPatientWeight({ patientId, weightKg } = {}, context = {}) {
    if (typeof weightKg !== "number" || !Number.isFinite(weightKg) || weightKg <= 0) {
      throw assignmentRejected(400, "A positive current weight is required");
    }
    const ctx = normalizeContext(context);
    const clinicId = resolveEventClinic({ boundClinicId: await boundClinic(), actor: ctx.actor, initiator: ctx.initiator, reviewer: ctx.reviewer });
    const requestFingerprint = operationFingerprint({
      operation: "patient.confirm-weight", input: { patientId, weightKg },
      actor: ctx.actor, initiator: ctx.initiator, reviewer: ctx.reviewer, clinicId,
    });
    const result = await authority.write(async (t) => {
      const request = await t.getRequest(ctx.requestId);
      if (request) return await replay(t, request, requestFingerprint);
      const patient = typeof patientId === "string" && await t.getRecord("patients", patientId);
      if (!patient) throw assignmentRejected(404, "Patient not found");
      if (patient.weightKg !== weightKg) throw assignmentRejected(400, "Weight has changed; reload the patient before confirming");
      const now = new Date();
      if (ctx.lease) await assertHolds(t, ctx.lease, await t.now()); // #178: decided on the transaction's clock
      return await commitChangeIn(t, "patient", { id: patientId, weightKg }, ctx, requestFingerprint, now, null, "patient.weight_confirmed");
    }, hooks);
    if (!result.replayed) await projectSafely();
    return result;
  }

  // --- #196 CLN-01: void or amend a saved prescription (rules in lib/prescriptionCorrections.js) ---------------------
  // One authority write: the target is re-read and re-checked, the roster is re-read (in this transaction for the
  // database roster) and the original prescriber's sign-off verified, then the correction record (and an amendment's
  // replacement, through the normal prescription path) commits with its revision, audit event and request row, and a
  // controlled entry gets its linked correction row on the hash chain. Any failure rolls all of it back.
  // input: { visitId, index, kind, reason, expected, replacement?, idempotencyKey }. options.env: the sign-off policy.
  async function controlledRowsAt(t, prescribedAt) {
    const next = new Date(Date.parse(prescribedAt) + 1).toISOString();
    const rows = [];
    for (let afterSeq = 0; ;) {
      const page = await t.listControlledSubstances({ afterSeq, prescribedFrom: prescribedAt, prescribedBefore: next });
      if (!page.length) return rows;
      rows.push(...page);
      afterSeq = page.at(-1).seq;
    }
  }
  // An older entry's provenance: this visit's change revisions only (indexed), paged, stopping at the first revision that
  // added the entry's position. Bounded to SAVE_EVIDENCE_PAGES pages; past that the entry is treated as unattributable.
  async function saveEvidenceIn(t, visitId, index, entry) {
    for (let page = 0, afterSeq = 0; page < SAVE_EVIDENCE_PAGES; page++) {
      const revisions = await t.listRecordRevisions({ collection: "visits", recordId: visitId, kind: "change", afterSeq, limit: SAVE_EVIDENCE_PAGE });
      const found = saveEvidence(revisions, visitId, index, entry);
      if (found !== undefined) return found;
      if (revisions.length < SAVE_EVIDENCE_PAGE) return null;
      afterSeq = revisions.at(-1).seq;
    }
    return null;
  }
  const correctionNotFound = () => new PrescriptionCorrectionError("No prescription at that position on this visit", { status: 404, code: "CORRECTION_NOT_FOUND", reason: "not_found" });

  async function correctPrescription(input, context = {}, { env = process.env } = {}) {
    const { visitId, index, ...body } = input ?? {};
    const request = parseCorrectionRequest(body);
    if (typeof visitId !== "string" || !visitId || !Number.isSafeInteger(index)) throw correctionNotFound();
    const replacement = request.replacement ? mapStrings(request.replacement, stripControlChars) : null;
    const ctx = { ...normalizeContext(context), requestId: `rxcorr-${request.idempotencyKey}` };
    const clinicId = resolveEventClinic({ boundClinicId: await boundClinic(), actor: ctx.actor, initiator: ctx.initiator, reviewer: ctx.reviewer });
    const requestFingerprint = operationFingerprint({
      operation: "prescription.correct", input: { visitId, index, ...request, replacement }, actor: ctx.actor, initiator: ctx.initiator, reviewer: ctx.reviewer, clinicId,
    });
    const prior = await authority.read(async (t) => {
      const stored = await t.getRequest(ctx.requestId);
      return stored && (await replay(t, stored, requestFingerprint));
    });
    if (prior) return prior;
    const result = await authority.write(async (t) => {
      const stored = await t.getRequest(ctx.requestId); // re-checked under the write lock (cross-process retries)
      if (stored) return await replay(t, stored, requestFingerprint);
      if (ctx.lease) await assertHolds(t, ctx.lease, await t.now());
      const visit = await t.getRecord("visits", visitId);
      if (!visit) throw correctionNotFound();
      const entry = correctionTarget(visit, index, request.expected);
      const vets = typeof veterinarians.listIn === "function" ? await veterinarians.listIn(t) : await veterinarians.list().catch(() => null);
      const evidence = entry.prescriberId ? null : await saveEvidenceIn(t, visitId, index, entry);
      const signer = correctionSignOff({ entry, vets, actor: ctx.actor, env, evidence });
      let original = null;
      if (entry.deaSchedule) {
        original = findOriginalLogRow(await controlledRowsAt(t, entry.prescribedAt), visit, index);
        if (!original) {
          throw new PrescriptionCorrectionError("The controlled-substance log row for this entry was not found, so it cannot be corrected. Nothing was changed.",
            { status: 409, code: "CORRECTION_LOG_MISSING", reason: "conflict" });
        }
      }
      const now = new Date();
      const correctedAt = now.toISOString();
      const correction = {
        id: `rxc-${crypto.randomBytes(8).toString("hex")}`, kind: request.kind, index, name: entry.name, prescribedAt: entry.prescribedAt,
        replacementIndex: replacement ? (visit.medications ?? []).length : null, reason: request.reason,
        prescribedBy: signer.prescribedBy, prescriberId: signer.prescriberId, signedOffBy: signer.approvedBy, correctedAt,
        controlledEntryId: original ? correctionLogEntryId(request.kind, original.entry_id) : null,
      };
      const controlledApproval = Object.freeze({ prescriberOnly: true, prescribedBy: signer.prescribedBy, approvedBy: signer.approvedBy });
      const fields = { id: visitId, prescriptionCorrections: [correction], ...(replacement ? { medications: [{ ...replacement, prescribedBy: signer.prescribedBy }] } : {}) };
      const rx = replacement
        ? { vets, vetNames: vets?.map((vet) => vet.name) ?? null, location: locationOf(), approval: controlledApproval, pinnedPrescriberId: signer.prescriberId }
        : null;
      const committed = await commitChangeIn(t, "visit", fields, { ...ctx, controlledApproval }, requestFingerprint, now, rx, CORRECTION_ACTIONS[request.kind]);
      if (original) {
        const prevHash = (await t.lastControlledSubstanceHash()) ?? CONTROLLED_GENESIS;
        const row = { ...controlledCorrectionRow({ original, kind: request.kind, approvedBy: signer.approvedBy, eventId: committed.event.eventId, correctedAt }), prev_hash: prevHash };
        row.hash = controlledLogHash(prevHash, row);
        hooks.beforeControlledSubstanceLog?.(row);
        await t.insertControlledSubstance(row);
      }
      return committed;
    }, hooks);
    if (!result.replayed) await projectSafely();
    return result;
  }

  // #196 report status: Map original entry_id -> "voided" | "superseded" for the given log rows, from a bounded lookup of
  // their own correction ids (whenever the correction was made), never a scan of the log.
  async function controlledSubstanceStatus(rows) {
    const ids = rows.flatMap((row) => [correctionLogEntryId("void", row.entry_id), correctionLogEntryId("amend", row.entry_id)]);
    return authority.read(async (t) => {
      const found = [];
      for (let i = 0; i < ids.length; i += MAX_ID_LOOKUP) found.push(...await t.findControlledSubstances(ids.slice(i, i + MAX_ID_LOOKUP)));
      return controlledLogStatus(found);
    });
  }

  const mutatePatient = (input, context = {}) => mutate("patient", input, context);
  const mutateVisit = (input, context = {}) => mutate("visit", input, context);

  // One audit append inside an open write transaction: idempotent per (requestId, action).
  async function appendIn(t, input) {
    const event = buildAuditEvent(input, { boundClinicId: await boundClinic(t) });
    const { eventId: _id, timestamp: _ts, requestId: _rid, ...comparable } = event;
    const eventFingerprint = fingerprint({ operation: "audit.append", event: comparable });
    if (input.requestId !== undefined) {
      const existing = await t.findEventByRequest(event.requestId, event.action);
      if (existing) {
        if (existing.fingerprint !== eventFingerprint) throw requestConflict();
        return existing.event;
      }
    }
    return await t.insertEvent(event, eventFingerprint);
  }

  // MA-16: per-clinic agent switches, default off. #58: three states (lib/agents/switches.js). The decision, its audit
  // event (who, the new and previous state, and the admin's reason) and the change to that agent's open jobs commit
  // together, so a worker can never claim a job the switch has already cancelled or held.
  const getAgentState = (agentId) => authority.read(async (t) => readAgentState(await t.getMeta(switchKey(agentId))));
  const getAgentSwitch = async (agentId) => (await getAgentState(agentId)) === "on";
  // #343: PostgreSQL uses the same legacy login and session boundary as hop publication.
  const agentPauseAvailable = () => authority.agentHopWritesReady?.() ?? true;
  // #163 MA-32: evaluation is the draft agent's evidence status ({ eligible, reason }), read before the transaction. An
  // authorized switch to on without it is refused (409 evaluation_required) and audited as denied, after the same
  // authorization as every switch, so a caller who may not switch never learns the evaluation status.
  async function setAgentState(agentId, state, { actor, reason, requestId, evaluation } = {}) {
    if (!agentRegistry.ids.includes(agentId) || !agentRegistry.get(agentId).triggers.length) throw Object.assign(new Error("Unknown agent"), { status: 404, expose: true });
    validateSwitchChange({ state, reason });
    const result = await authority.write(async (t) => {
      // As with approvals, a store bound to no clinic is single-user local development.
      const ok = (actor?.type === "staff" && actor.role === "admin") || (actor?.type === "anonymous" && await boundClinic(t) === null);
      const previousState = readAgentState(await t.getMeta(switchKey(agentId)));
      const unevaluated = ok && state === "on" && evaluation !== undefined && evaluation?.eligible !== true;
      let count = 0;
      if (ok && !unevaluated) {
        if (state === "paused" && !await t.agentHopWritesReady()) {
          throw Object.assign(new Error("Pause is available after the database rollout is activated."), {
            code: "AGENT_PAUSE_ROLLOUT_PENDING", status: 409, expose: true,
          });
        }
        await t.setMeta(switchKey(agentId), state);
        const at = await t.now();
        // #261: every open job, page by page in this same transaction, so none is left runnable past a page limit.
        await eachStateRow(t, JOBS_TABLE, { now: at, owner: "open" }, async (row) => {
          if (row.data?.agentId !== agentId) return;
          const patch = switchPatch(row.data, state, at);
          if (!patch) return;
          await t.putState(JOBS_TABLE, { id: row.id, owner: patch.owner, expiresAt: row.expiresAt, data: patch.data });
          count += 1;
        });
      }
      const applied = ok && !unevaluated;
      await appendIn(t, { action: "agent.switch", outcome: applied ? "success" : "denied", actor, target: { type: "agent", id: agentId },
        ...(requestId ? { requestId } : {}), metadata: { decision: state === "on" ? "approve" : "reject", agentState: state, previousState, switchReason: reason,
          ...(applied ? { count } : {}), ...(unevaluated ? { reason: "not_evaluated" } : {}) } });
      return ok ? { state, previousState, count, unevaluated } : null;
    });
    if (!result) throw Object.assign(new Error("Administrator role required"), { status: 403, expose: true });
    if (result.unevaluated) {
      throw Object.assign(new Error("A passing live evaluation report for the pinned model and current behaviour is required"), {
        status: 409, expose: true, code: "evaluation_required", reason: evaluation?.reason ?? "evaluation_required" });
    }
    const { unevaluated: _unevaluated, ...changed } = result;
    return changed;
  }

  const getCatalogFlagsVersion = () => authority.read(async t => (await t.getMeta("catalogFlagsVersion")));

  async function processCatalogFlags(input) {
    if (!matchingCatalogDiff(input.diff, input.catalogVersion)) return [];
    return authority.write(async t => {
      if ((await t.getMeta("catalogFlagsVersion")) === input.catalogVersion) return [];
      const createdAt = new Date(input.now?.() ?? Date.now()).toISOString();
      const flags = detectCatalogFlags({ ...input, patients: await t.listRecords("patients"), visits: await t.listRecords("visits") });
      for (const candidate of flags) {
        const flag = { ...candidate, id: crypto.randomUUID(), createdAt };
        await t.insertCatalogFlag(flag);
        await appendIn(t, { action: "catalog.flagged", outcome: "success", actor: await systemActor("catalog-flags", t),
          target: { type: "catalog_flag", id: flag.id }, metadata: { source: "system" } });
        Object.assign(candidate, flag);
      }
      await t.setMeta("catalogFlagsVersion", input.catalogVersion);
      return flags;
    });
  }

  async function listCatalogFlags({ prescribedBy, actorId } = {}) {
    return authority.read(async t => Promise.all((await t.listCatalogFlags())
      .filter(flag => prescribedBy === undefined || normalisePrescriber(flag.prescribedBy) === normalisePrescriber(prescribedBy))
      .map(async flag => ({ ...flag, patientName: (await t.getRecord("patients", flag.patientId))?.name ?? flag.patientId,
        drug: (await t.getRecord("visits", flag.visitId))?.medications?.[flag.medicationIndex]?.name ?? flag.cfr,
        acknowledged: actorId ? await t.hasCatalogFlagAck(flag.id, actorId) : false }))));
  }

  async function acknowledgeCatalogFlag(flagId, { actor, requestId } = {}) {
    return authority.write(async t => {
      if (!(await t.listCatalogFlags()).some(flag => flag.id === flagId)) throw assignmentRejected(404, "Catalog flag not found");
      const actorId = actor?.id ?? (actor?.type === "anonymous" ? "local-user" : null);
      if (!actorId) throw assignmentRejected(403, "A veterinarian identity is required");
      if ((await t.hasCatalogFlagAck(flagId, actorId))) throw assignmentRejected(409, "Already acknowledged by this veterinarian");
      const acknowledgement = { flagId, actorId, createdAt: new Date().toISOString() };
      await t.insertCatalogFlagAck(acknowledgement);
      await appendIn(t, { action: "catalog.flag_acknowledged", outcome: "success", actor, ...(requestId ? { requestId } : {}),
        target: { type: "catalog_flag", id: flagId }, metadata: { source: "ui" } });
      return acknowledgement;
    });
  }

  // #258: admission, job selection, the duplicate receipt and the success audit share the authority writer.
  async function requestAgentJobIn(t, input, { killSwitch, now, staffRequest }) {
    const { target: { id: visitId }, metadata: { toAgent: agentId }, actor, causationId } = input;
    const { state } = effectiveAgentState(await t.getMeta(switchKey(agentId)), { killSwitch });
    if (state !== "on") throw agentDisabledError(agentId, state);
    const at = authority.clockSource === "database" ? await t.now() : now();

    const scope = staffRequest && rerunReceiptScope({
      clinicId: await boundClinic(t), actorId: actor.id, staffSessionId: staffRequest.staffSessionId, visitId, agentId,
    });
    if (scope) {
      if (at - staffRequest.requestedAt >= RERUN_WRITER_BUDGET_MS) throw storageBusy();
      // Use the earliest covering receipt: a newer deliberate click may commit before an older blocked duplicate.
      for await (const { data } of stateRows(t, RERUN_RECEIPTS_TABLE, { owner: scope, now: at })) {
        if (!matchesRerunReceipt(staffRequest.requestedAt, data.acceptedAt)) continue;
        const job = await t.getState(JOBS_TABLE, data.jobId);
        if (job?.data.status === "skipped" && job.data.reason === "agent_off") continue;
        return { id: data.jobId };
      }
    }

    const job = await selectAgentJobIn(t, { visitId, agentId, causationId, at });
    if (scope) {
      await t.putState(RERUN_RECEIPTS_TABLE, {
        id: crypto.randomUUID(), owner: scope, data: { jobId: job.id, acceptedAt: at },
        expiresAt: at + RERUN_DUPLICATE_MS + RERUN_WRITER_BUDGET_MS,
      });
    }
    return job;
  }

  async function selectAgentJobIn(t, { visitId, agentId, causationId, at }) {
    let running;
    let waiting;
    await eachStateRow(t, JOBS_TABLE, { now: at, owner: "open" }, (row) => {
      const { data } = row;
      if (data.visitId !== visitId || data.agentId !== agentId) return;
      // A running job may still owe evidence after the freshness deadline (#257).
      if (data.status === "running") running ??= row;
      else if (at - data.queuedAt <= STALE_MS) waiting ??= row;
    });
    if (running) return { id: running.id };
    if (waiting) {
      const data = rerunPatch(waiting.data, at);
      if (data) await t.updateState(JOBS_TABLE, waiting.id, data);
      return { id: waiting.id };
    }
    const id = crypto.randomUUID();
    await t.putState(JOBS_TABLE, { id, owner: "open", expiresAt: at + JOB_TTL_MS,
      data: { agentId, event: STAFF_EVENT, visitId, status: "queued", attempts: 0, queuedAt: at, nextAt: at, ...(causationId ? { causationId } : {}) } });
    return { id };
  }

  // #344: publication and retirement share the authority writer with review, expiry and lease takeover.
  async function publishDraftIn(t, input, publication, { item, ttlMs, max, recover }, at) {
    const table = "pending_approvals";
    const id = input.target.id;
    const owner = draftSessionOf(publication);
    const scoped = (data) => data.agent === publication.agentId && data.params?.id === publication.visitId;
    const sameRun = (data) => scoped(data) && data.run?.runId === publication.runId &&
      data.trigger?.jobId === publication.id && data.trigger.event === publication.event;
    if (input.action !== WORKFLOW_ACTIONS.proposal || input.runId !== publication.runId || input.requestId !== id ||
        (!recover && (id !== draftIdForRun(publication.runId) || item?.sessionId !== owner || !sameRun(item)))) throw requestConflict();

    const row = await t.getState(table, id);
    if (row && (row.owner !== owner || !sameRun(row.data))) throw requestConflict();
    const existing = (await t.findEventByRequest(id, WORKFLOW_ACTIONS.proposal))?.event;
    if (existing && (existing.target.id !== id || existing.runId !== publication.runId)) throw requestConflict();
    // An existing row or receipt belongs to this run. Reconcile it in place, even if it has since been retired.
    if (row || existing || recover) {
      const event = existing ?? (row ? await appendIn(t, input) : null);
      if (row && !row.data.proposalEventId) await t.updateState(table, id, { ...row.data, proposalEventId: event.eventId });
      return event ? { event, retired: [], inserted: false } : null;
    }

    const prior = [];
    let remaining = 0;
    for await (const candidate of stateRows(t, table, { owner, now: at })) {
      if (scoped(candidate.data) && candidate.data.trigger?.jobId && candidate.data.run?.runId && !candidate.data.expiryClaim) prior.push(candidate);
      else remaining++;
    }
    if (remaining >= max) return null;

    await t.putState(table, { id, owner, expiresAt: at + ttlMs, data: item });
    const event = await appendIn(t, input);
    await t.updateState(table, id, { ...item, proposalEventId: event.eventId });
    for (const previous of prior) {
      const { id: proposalId, data } = previous;
      // A #341 worker could have committed just the row. Preserve its run's receipt before removing it.
      const evidence = (await t.findEventByRequest(proposalId, WORKFLOW_ACTIONS.proposal))?.event ??
        await appendIn(t, proposalInput({ ...data, proposalId, fields: proposalFields(data.diff) }, data.executor));
      await t.takeState(table, proposalId, { owner, now: at });
      await appendIn(t, proposalTerminalInput({ ...data, proposalId, runId: data.run.runId, terminal: "cancelled",
        actor: data.executor, reason: "cancelled", causationId: evidence.eventId }, data.executor));
    }
    return { event, retired: prior, inserted: true };
  }

  // options.lease (#17): the event commits only while the caller still holds that lease (fencing).
  async function appendAuditEvent(input, { lease, jobClaim, jobRequest, jobPublication, draft } = {}) {
    validateAuditInput(input);
    if (Object.hasOwn(input, "requestId")) validateToken(input.requestId, "requestId");
    buildAuditEvent(input, { boundClinicId: await boundClinic() }); // validate fully before touching storage
    return authority.write(async (t) => {
      if (lease) await assertHolds(t, lease, await t.now()); // #178: the transaction's clock
      if (jobPublication) {
        const at = await checkJobPublication(t, jobPublication);
        if (draft) return publishDraftIn(t, input, jobPublication, draft, at);
      }
      // #261: the run-start event admits the job under the same writer as setAgentState. A reservation alone cannot run.
      if (jobClaim) {
        const row = await t.getState(JOBS_TABLE, jobClaim.id);
        if (row?.owner !== "open" || row.data.status !== "running" || !jobClaim.claim || row.data.claim !== jobClaim.claim ||
            !(row.data.leaseUntil > await t.now())) throw leaseFenced();
        const state = readAgentState(await t.getMeta(switchKey(row.data.agentId)));
        if (state !== "on") throw agentDisabledError(row.data.agentId, state);
        // #257: a recovery worker has confirmed the previous audit. Clear its debt only when this run starts.
        await t.updateState(JOBS_TABLE, row.id, { ...row.data, runId: input.runId, owedAudit: null });
      }
      const requested = jobRequest ? await requestAgentJobIn(t, input, jobRequest) : null;
      const event = await appendIn(t, input);
      return requested ?? event;
    });
  }

  // #17: runs work(handle) in ONE write transaction combining lease state and audit events, so a
  // claim, its fencing check and the evidence it guards commit (or roll back) together.
  async function leaseTransaction(work) {
    return authority.write(async (t) => {
      const now = await t.now(); // #178 HA-02 (K2): the database clock on PostgreSQL, so skewed replicas agree
      const current = async (kind, key) => { checkLeaseKey(kind, key); return await t.getLease(kind, key); };
      const ttl = (ttlMs) => { if (!validLeaseMs(ttlMs)) throw leaseInvalid(); return ttlMs; };
      const handle = {
        now,
        async append(input) {
          validateAuditInput(input);
          if (Object.hasOwn(input, "requestId")) validateToken(input.requestId, "requestId");
          return await appendIn(t, input);
        },
        async events({ requestId, action, afterSequence = 0, throughSequence, order, limit = 100 } = {}) {
          return await t.listEvents(auditQuery({ requestId, action, afterSequence, throughSequence, order, limit }));
        },
        lease: async (kind, key) => (await current(kind, key)),
        status: async (kind, key) => leaseStatus(await current(kind, key), now),
        async acquire(kind, key, ttlMs) {
          const row = await current(kind, key);
          if (leaseStatus(row, now) === "live") throw leaseHeld();
          const lease = { kind, key, owner: crypto.randomUUID(), fence: (row?.fence ?? 0) + 1, expiresAt: now + ttl(ttlMs), state: "held" };
          await t.putLease(lease);
          return { kind, key, owner: lease.owner, fence: lease.fence, expiresAt: lease.expiresAt };
        },
        async check(lease) { await assertHolds(t, lease, now); },
        async renew(lease, ttlMs) {
          await assertHolds(t, lease, now);
          const expiresAt = now + ttl(ttlMs);
          await t.putLease({ ...(await t.getLease(lease.kind, lease.key)), expiresAt });
          return expiresAt;
        },
        async release(lease) {
          await assertHolds(t, lease, now);
          await t.putLease({ ...(await t.getLease(lease.kind, lease.key)), state: "released" });
        },
        // Atomically takes over an EXPIRED held lease (a crashed or stalled owner) for recovery.
        async recover(kind, key) {
          const row = await current(kind, key);
          if (leaseStatus(row, now) !== "expired") return false;
          await t.putLease({ ...row, owner: crypto.randomUUID(), fence: row.fence + 1, state: "recovered" });
          return true;
        },
        async expired(kind, limit = 100) {
          if (!LEASE_KINDS.includes(kind)) throw leaseInvalid();
          return await t.listLeases({ kind, state: "held", expiresAtOrBefore: now, limit });
        },
      };
      return await work(handle);
    });
  }

  const renewLease = (lease, ttlMs) => leaseTransaction((h) => h.renew(lease, ttlMs));

  // FDA prescription pre-check (lib/prescriptions.js): returns why the new medication entries in a proposed
  // visit change could not be saved as complete prescription records, or null. Read-only; the save re-checks.
  async function prescriptionProblem(fields, { deferPrescriber = false } = {}) {
    if (!fields?.medications?.length && fields?.patientId == null) return null;
    const vets = deferPrescriber ? null : await veterinarians.list().catch(() => null);
    const vetNames = vets?.map((v) => v.name) ?? null;
    return authority.read(async (t) => {
      const existing = fields.id ? await t.getRecord("visits", fields.id) : null;
      if (fields.id && !existing) return null; // the save reports the unknown visit itself
      const patientId = effectivePatientId(fields, existing);
      const patient = patientId ? await t.getRecord("patients", patientId) : null;
      const extraLabel = extraLabelProblem(extraLabelEntries(fields, existing), { species: patient?.species });
      if (extraLabel) return extraLabel;
      if (!fields.medications?.length) return null;
      if (isDeceased(patient)) return PATIENT_DECEASED; // #74: the save refuses it too (applyVisit)
      if (deferPrescriber) return null; // Check the completed local fields before the approval can apply.
      try {
        const now = new Date().toISOString();
        // Approval is checked at save time only; registration and quantity are reported before a proposal exists.
        completeControlled(completePrescriptions(normalizeNewMedications(withoutServerFields(fields.medications)), {
          patient: patientId ? await t.getRecord("patients", patientId) : null,
          assignedVeterinarian: fields.assignedVeterinarian ?? existing?.assignedVeterinarian ?? null,
          vetNames, location: locationOf(), now,
        }), { vets, now, requireApproval: false });
        return null;
      } catch (error) {
        if (error?.code === "PRESCRIPTION_RECORD_INCOMPLETE") return error.message;
        throw error;
      }
    });
  }

  // Read-only preflight for a patient change (#52): why it could not be saved because of extra-label records
  // on the patient's visits, or null. The save re-checks inside its transaction.
  async function patientProblem(fields) {
    if (!fields?.id || !Object.hasOwn(fields, "species")) return null;
    return authority.read(async (t) => speciesChangeProblem(await t.getRecord("patients", fields.id), fields, await t.listRecords("visits")));
  }

  // Permanent agent-to-agent message log (lib/agentMessages.js): the full message, its hash-chain link and an
  // "agent.message" audit event commit in ONE transaction, or nothing does. actor is the executing principal.
  async function appendAgentMessage(input, { actor } = {}) {
    const message = validateAgentMessage(input);
    const executor = normalizeActor(actor);
    return authority.write(async (t) => {
      const messageId = crypto.randomUUID();
      const event = await appendIn(t, {
        action: AGENT_MESSAGE_ACTION, outcome: message.kind === "error" ? "failure" : "success",
        actor: executor, initiator: message.initiator, target: { type: "agent_message", id: messageId },
        ...(message.runId ? { runId: message.runId } : {}),
        metadata: { fromAgent: message.fromAgent, toAgent: message.toAgent, messageKind: message.kind, messageChars: message.content.length },
      });
      const row = { ...message, messageId, createdAt: event.timestamp, eventId: event.eventId };
      const prevHash = (await t.lastAgentMessageHash()) ?? GENESIS_HASH;
      const hash = agentMessageHash(prevHash, row);
      const seq = await t.insertAgentMessage({ ...row, prevHash, hash });
      await t.upsertAgentConversation(conversationSummary({ ...row, seq }, await t.agentConversationContext(row.runId)));
      return { ...row, seq, prevHash, hash };
    });
  }

  async function rebuildAgentConversations(t) {
    if (!(await t.agentConversationsNeedRebuild())) return;
    for (let page = await t.listAgentMessages({ limit: 10000 }); page.length; page = await t.listAgentMessages({ afterSeq: page.at(-1).seq, limit: 10000 })) {
      for (const row of page) await t.upsertAgentConversation(conversationSummary(row, await t.agentConversationContext(row.runId)));
    }
  }

  async function listAgentMessages({ conversationId, filters = {}, afterSeq = 0, limit = 1000 } = {}) {
    if (conversationId !== undefined) validateToken(conversationId, "conversationId");
    return authority.read(async (t) => (Object.keys(filters).length
      ? await t.listFilteredAgentMessages({ conversationId, filters, afterSeq, limit })
      : await t.listAgentMessages({ conversationId, afterSeq, limit })));
  }

  async function listAgentConversations(options = {}) {
    return authority.read(async (t) => await t.listAgentConversations(options));
  }

  // Deterministic request ID plus the write lock deduplicates concurrent/restarted readers.
  async function alertAgentMessageChain(chain) {
    if (chain.ok) return;
    return authority.write(async (t) => {
      const requestId = `agent-chain-broken-${chain.brokenAt}`;
      if (await t.findEventByRequest(requestId, "agent_messages.chain_broken")) return;
      return await appendIn(t, { action: "agent_messages.chain_broken", outcome: "failure", requestId,
        actor: await systemActor("agent-chain-check", t), target: { type: "agent_message", id: String(chain.brokenAt) },
        metadata: { reason: "invalid", offset: chain.brokenAt } });
    });
  }

  // Walks the whole log in pages and checks every hash link.
  async function verifyAgentMessages() {
    return authority.read(async (t) => {
      const rows = [];
      for (let page = await t.listAgentMessages({ limit: 10000 }); page.length; page = (await t.listAgentMessages({ afterSeq: page.at(-1).seq, limit: 10000 }))) {
        rows.push(...page);
      }
      return verifyAgentMessageChain(rows);
    });
  }

  // #51 controlled-substance log: every row in seq order, filtered by UTC prescribing date and drug name.
  async function readControlledLog(bounds = {}) {
    return authority.read(async (t) => {
      const rows = [];
      const page = async (afterSeq) => (await t.listControlledSubstances({ afterSeq, limit: 10000, ...bounds }));
      for (let rowsPage = await page(0); rowsPage.length; rowsPage = (await page(rowsPage.at(-1).seq))) rows.push(...rowsPage);
      return rows;
    });
  }
  async function listControlledSubstanceLog({ from, to, drug } = {}) {
    const after = new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000).toISOString();
    const rows = await readControlledLog({ prescribedFrom: `${from}T00:00:00.000Z`, prescribedBefore: after });
    return filterControlledRows(rows, { from, to, drug });
  }
  const verifyControlledSubstanceLog = async () => verifyControlledLogChain(await readControlledLog());

  // Ascending (the default, unchanged) reads after an exclusive afterSequence. Descending (#37) reads newest
  // first at or below an explicit inclusive throughSequence (so no caller needs watermark+1 arithmetic).
  function auditQuery(options) {
    const { afterSequence = 0, throughSequence, order = "asc", limit = 1000, action, requestId } = options ?? {};
    const bad = () => new StorageError("Invalid audit query", { code: "AUDIT_INVALID", status: 400 });
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0) throw bad();
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10000) throw bad();
    if (action !== undefined && typeof action !== "string") throw bad();
    if (order !== "asc" && order !== "desc") throw bad();
    if (order === "desc" ? !Number.isSafeInteger(throughSequence) || throughSequence < 0 : throughSequence !== undefined) throw bad();
    if (requestId !== undefined) validateToken(requestId, "requestId");
    return order === "desc" ? { afterSequence, throughSequence, order, limit, action, requestId } : { afterSequence, limit, action, requestId };
  }

  async function listAuditEvents(options = {}) {
    const query = auditQuery(options);
    return authority.read(async (t) => (await t.listEvents(query)));
  }

  async function getAuditHealth() {
    let clinicBound = false;
    try {
      clinicBound = (await getClinicBinding()).bound;
      const stats = await authority.read(async (t) => {
        await t.quickCheck();
        return await t.eventStats();
      });
      await authority.probeWrite();
      return { status: "ok", schemaVersion: 1, lastSequence: stats.lastSequence, eventCount: stats.eventCount, clinicBound };
    } catch {
      return { status: "unavailable", schemaVersion: 1, lastSequence: null, eventCount: null, clinicBound };
    }
  }

  // ---- #21 trusted legacy history import (admin CLI only; never routed over HTTP or appendAuditEvent) ----
  // Rows arrive already classified (lib/legacyClassification.js). Each batch is ONE authority write: every
  // event is rebuilt and must equal its input, name the bound clinic and match its row identity; the
  // ledger row and the event commit together, so retries, restarts and copies cannot duplicate evidence.
  const importInvalid = (message = "Invalid imported audit batch row") => new AuditValidationError(message, "IMPORT_INVALID", 400);
  const ROW_KEY = /^(change|activity):[A-Za-z0-9_.:-]{1,200}$/;
  const HASH = /^[0-9a-f]{64}$/;
  const MAX_IMPORT_BATCH = 5000;

  async function prepareImportRows(rows, runId) {
    if (!Array.isArray(rows) || rows.length > MAX_IMPORT_BATCH) throw importInvalid("Invalid imported audit batch");
    const bound = await boundClinic();
    if (!bound) throw new StorageError("Legacy history import requires a clinic-bound volume", { code: "CLINIC_UNBOUND", status: 409 });
    return rows.map((row) => {
      if (!row || typeof row !== "object" || Object.keys(row).some((key) => !["rowKey", "payloadHash", "event"].includes(key)) ||
        typeof row.rowKey !== "string" || !ROW_KEY.test(row.rowKey) || typeof row.payloadHash !== "string" || !HASH.test(row.payloadHash)) throw importInvalid();
      const event = buildImportedAuditEvent(row.event);
      if (!isDeepStrictEqual(event, row.event)) throw importInvalid("Invalid imported audit event");
      if (event.eventId !== importEventId(row.rowKey)) throw importInvalid("Imported event does not match its row identity");
      if (event.clinicId !== bound) throw new AuditValidationError("Imported event does not match the clinic storage binding", "AUDIT_CLINIC_MISMATCH", 403);
      if (event.provenance.kind !== "legacy_import" || (runId !== undefined && event.provenance.batchId !== runId)) throw importInvalid("Imported event does not belong to this run");
      return { rowKey: row.rowKey, payloadHash: row.payloadHash, event };
    });
  }

  // Ledger decision for one row inside a transaction: new, previously imported, or a collision.
  async function importDecision(t, row) {
    const existing = await t.getImportRow(row.rowKey);
    if (existing) return existing.payloadHash === row.payloadHash ? { code: "previously_imported", duplicate: true } : { code: "id_collision" };
    if ((await t.getEvent(row.event.eventId))) return { code: "event_id_collision" };
    return null;
  }

  async function importLegacyAuditBatch({ runId, batchId, rows = [], summary } = {}) {
    validateToken(runId, "runId");
    validateToken(batchId, "batchId");
    const prepared = await prepareImportRows(rows, runId);
    let summaryEvent = null;
    if (summary !== undefined) {
      summaryEvent = buildImportedAuditEvent(summary);
      const { metadata, provenance } = summaryEvent;
      if (!isDeepStrictEqual(summaryEvent, summary) || provenance.kind !== "legacy_import_run" || provenance.batchId !== runId ||
        summaryEvent.action !== "storage.legacy_import" || summaryEvent.clinicId !== await boundClinic() ||
        metadata.acceptedCount + metadata.rejectedCount + metadata.duplicateCount !== metadata.totalCount) throw importInvalid("Invalid imported audit run summary");
    }
    return authority.write(async (t) => {
      const accepted = [];
      const duplicates = [];
      const rejected = [];
      for (const row of prepared) {
        const decision = await importDecision(t, row);
        if (decision) { (decision.duplicate ? duplicates : rejected).push({ rowKey: row.rowKey, code: decision.code }); continue; }
        await t.insertEvent(row.event, row.payloadHash);
        await t.putImportRow({ rowKey: row.rowKey, payloadHash: row.payloadHash, eventId: row.event.eventId, batchId, sourceRef: row.event.provenance.sourceRef, importedAt: row.event.provenance.importedAt });
        accepted.push(row.rowKey);
      }
      let committedSummary = null;
      if (summaryEvent) {
        committedSummary = (await t.insertEvent(summaryEvent, fingerprint({ operation: "legacy.import.run", runId })));
        await t.setMeta("legacy_import_last_run", JSON.stringify({ runId, eventId: summaryEvent.eventId, importedAt: summaryEvent.provenance.importedAt }));
      }
      return { accepted, duplicates, rejected, summaryEvent: committedSummary };
    }, hooks);
  }

  // Read-only dry-run counterpart: the same ledger decisions without writing anything.
  async function previewLegacyImportRows(rows) {
    const prepared = await prepareImportRows(rows);
    return authority.read(async (t) => Promise.all(prepared.map(async (row) => {
      const decision = await importDecision(t, row);
      return { rowKey: row.rowKey, code: decision?.code ?? null, duplicate: Boolean(decision?.duplicate) };
    })));
  }

  // Metadata the import needs: binding, cutover time and source hashes, and the canonical legacy revisions.
  async function readLegacyHistoryState() {
    return authority.read(async (t) => {
      let cutoverSources = [];
      try { cutoverSources = JSON.parse((await t.getMeta("migration_provenance")) ?? "null")?.sources ?? []; } catch { cutoverSources = []; }
      return {
        clinicId: await t.getMeta("clinic_id"),
        cutoff: await t.getMeta("migration_cutoff"),
        cutoverSources: Array.isArray(cutoverSources) ? cutoverSources.filter((s) => s && typeof s.sha256 === "string") : [],
        legacyRevisions: (await t.listRevisions({ kinds: ["legacy"] })).map(({ seq, entry }) => ({ seq, entry })),
        importedRowCount: await t.importRowCount(),
      };
    });
  }
  // ---- end #21 ----

  async function listChanges() {
    return authority.read(async (t) => (await t.listRevisions({ kinds: REVISION_KINDS })).map(({ entry }) =>
      entry.actor ? entry : { ...entry, actor: UNKNOWN_ACTOR, attribution: "legacy" }));
  }

  // #53 forced removal of saved prescription records, inside the recovery transaction that removes them: one
  // prescription.force_removed event (counts and the target only; audit metadata never carries free text) and one
  // protected revision that keeps the operator's reason and every removed entry exactly as it was saved.
  async function recordForcedRemoval(t, { target, dropped, reason, actor, cause, now }) {
    const revisionId = crypto.randomBytes(8).toString("hex");
    const visitIds = [...new Set(dropped.map((d) => d.visitId))];
    const event = buildAuditEvent({
      action: PRESCRIPTION_FORCE_ACTION, outcome: "success", actor, target, requestId: cause.requestId, causationId: cause.eventId,
      scope: { collection: "visits", recordIds: visitIds.slice(0, 100), count: visitIds.length, truncated: visitIds.length > 100 },
      metadata: { count: dropped.length, source: "recovery" },
    }, { boundClinicId: await boundClinic(t), now, protectedRevisionRef: revisionId });
    const committed = await t.insertEvent(event, fingerprint({ operation: PRESCRIPTION_FORCE_ACTION, target, eventId: event.eventId }));
    await t.insertRevision({
      revisionId, kind: PRESCRIPTION_FORCE_REVISION, collection: "visits", eventId: event.eventId,
      entry: { id: revisionId, at: event.timestamp, type: PRESCRIPTION_FORCE_REVISION, source: "recovery", actor, target, reason, entries: dropped, causationId: cause.eventId, eventId: event.eventId },
    });
    return committed;
  }

  // #131 override of the species guard, inside the recovery transaction it covers: one prescription.force_species
  // event (target, visit scope and entry count only; never free text) caused by the restore/revert event, and one
  // protected revision that keeps the operator's reason and the affected extra-label entries as they now stand.
  async function recordForcedSpecies(t, { target, affected, reason, actor, cause, now }) {
    const revisionId = crypto.randomBytes(8).toString("hex");
    const visitIds = affected.map((a) => a.visitId);
    const event = buildAuditEvent({
      action: PRESCRIPTION_FORCE_SPECIES_ACTION, outcome: "success", actor, target, requestId: cause.requestId, causationId: cause.eventId,
      scope: { collection: "visits", recordIds: visitIds.slice(0, 100), count: visitIds.length, truncated: visitIds.length > 100 },
      metadata: { count: affected.reduce((n, a) => n + a.entries.length, 0), source: "recovery" },
    }, { boundClinicId: await boundClinic(t), now, protectedRevisionRef: revisionId });
    await t.insertEvent(event, fingerprint({ operation: PRESCRIPTION_FORCE_SPECIES_ACTION, target, eventId: event.eventId }));
    await t.insertRevision({
      revisionId, kind: PRESCRIPTION_FORCE_SPECIES_REVISION, collection: "visits", eventId: event.eventId,
      entry: { id: revisionId, at: event.timestamp, type: PRESCRIPTION_FORCE_SPECIES_REVISION, source: "recovery", actor, target, reason, visits: affected, causationId: cause.eventId, eventId: event.eventId },
    });
  }

  // Replaces both collections from a validated snapshot in one recovery transaction with its own evidence.
  // #53: refused (before any safety snapshot, and again under the write lock) when it would drop a saved
  // prescription record, unless context.forcePrescription carries a valid reason.
  // context.snapshotBefore(t, state), when given, writes the caller's safety snapshot inside this transaction (#131).
  // #131: likewise refused when the restored patients and visits would leave an extra-label record that #52's
  // species rule refuses; the same forcePrescription reason overrides it (audited as prescription.force_species).
  async function restoreState({ snapshotId, patients, visits, clinicId = null, photos }, context = {}) {
    validateToken(snapshotId, "snapshot id");
    validateState({ patients, visits });
    if (clinicId !== null && clinicId !== await boundClinic()) {
      throw new StorageError("Snapshot does not belong to this clinic storage", { code: "RECOVERY_CLINIC_MISMATCH", status: 409 });
    }
    const reason = context.forcePrescription ? validateForceReason(context.forcePrescription.reason) : null;
    const operation = `Restoring snapshot ${snapshotId}`;
    const proposed = { patients, visits };
    const guard = (before) => {
      const dropped = droppedPrescriptions(before.visits, visits);
      const locked = lockedCorrections(dropped); // #196: never, even when forced
      if (locked.length) throw correctionLockRefusal(operation, locked);
      if (dropped.length && !reason) throw retentionRefusal(operation, dropped);
      const species = speciesRecoveryProblems(before, proposed);
      if (species.length && !reason) throw speciesRefusal(operation, species);
      return { dropped, species };
    };
    guard(await authority.read(readRecords));
    await context.beforeApply?.();
    const actor = context.actor ? normalizeActor(context.actor) : await systemActor("recovery-cli");
    const result = await authority.write(async (t) => {
      const before = await readRecords(t);
      const { dropped, species } = guard(before);
      const binding = await boundClinic(t);
      if ((clinicId !== null || photos !== undefined) && clinicId !== binding) {
        throw new StorageError("Snapshot does not belong to this clinic storage", { code: "RECOVERY_CLINIC_MISMATCH", status: 409 });
      }
      const active = binding ? await t.listPhotoAttachments(binding) : [];
      const photoChanges = await planPhotoRestore(t, binding, active, proposed, photos);
      const photoChangesCount = photoChanges.attached.length + photoChanges.detached.length;
      // #131: the caller's safety snapshot of exactly this pre-restore state, in this transaction (lib/backups.js).
      const safetySnapshotId = (await context.snapshotBefore?.(t, before)) ?? null;
      const revisionId = crypto.randomBytes(8).toString("hex");
      const now = new Date();
      const event = buildAuditEvent({
        action: "storage.restore", outcome: "success", actor, target: { type: "snapshot", id: snapshotId },
        ...(context.requestId ? { requestId: context.requestId } : {}),
        metadata: { patientCount: patients.length, visitCount: visits.length, source: "recovery",
          ...(photoChangesCount ? { updatedCount: photoChangesCount } : {}) },
      }, { boundClinicId: binding, now, protectedRevisionRef: revisionId });
      await t.replaceCollection("patients", patients);
      await t.replaceCollection("visits", visits);
      for (const id of photoChanges.detached) await t.setPhotoAttachmentActive(binding, id, false);
      for (const id of photoChanges.attached) await t.setPhotoAttachmentActive(binding, id, true);
      const committed = await t.insertEvent(event, fingerprint({ operation: "storage.restore", snapshotId, eventId: event.eventId }));
      await t.insertRevision({ revisionId, kind: "restore", eventId: event.eventId, entry: { id: revisionId, at: event.timestamp, type: "restore", snapshotId, before, after: proposed,
        ...(photoChangesCount ? { photoChanges } : {}), eventId: event.eventId } });
      if (dropped.length) await recordForcedRemoval(t, { target: { type: "snapshot", id: snapshotId }, dropped, reason, actor, cause: committed, now });
      if (species.length) await recordForcedSpecies(t, { target: { type: "snapshot", id: snapshotId }, affected: species, reason, actor, cause: committed, now });
      return { ...committed, removedPrescriptions: dropped.length, forcedSpeciesVisits: species.length, safetySnapshotId };
    }, hooks);
    await projectSafely();
    return result;
  }

  async function findChange(id) {
    const change = await authority.read(async (t) => (await t.findRevision(id, REVISION_KINDS)));
    if (!change || !COLLECTIONS[change.entry.type] || typeof change.entry.recordId !== "string") throw new Error(`No change with id ${id}`);
    return change.entry;
  }

  // Puts the record back as it was before the change (or removes it if the change created it).
  // #53: refused when that would drop a saved prescription record, unless forcePrescription carries a valid
  // reason. --force (the changed-since override) never overrides this guard.
  // #90: a revert that would delete a patient is always refused while any visit references it (no cascade; the
  // operator reverts or reassigns the visits first). A revert that would delete a visit with medication entries
  // is refused unless removePrescriptions carries a valid reason; that path is audited as
  // visit.revert_prescription_removed with a protected revision of the removed entries, and it replaces #53's
  // force path for that visit. Every guard runs before the safety snapshot and again under the write lock.
  // #131: refused when the post-revert patients and visits would leave an extra-label record that #52's species
  // rule refuses, unless forcePrescription carries a valid reason (audited as prescription.force_species).
  // snapshotBefore(t, state), when given, writes the caller's safety snapshot inside the revert transaction (#131).
  async function revertChange(id, { force = false, actor: providedActor, beforeApply, snapshotBefore, forcePrescription, removePrescriptions } = {}) {
    const change = await findChange(id);
    const collection = COLLECTIONS[change.type];
    const mismatch = (current) => !force && !isDeepStrictEqual(current ?? null, change.after ?? null);
    const refuse = () => new Error(`${change.type} ${change.recordId} has changed since change ${id}; use --force to revert it anyway`);
    const reason = forcePrescription ? validateForceReason(forcePrescription.reason) : null;
    const removalReason = removePrescriptions ? validateForceReason(removePrescriptions.reason) : null;
    const operation = `Reverting change ${id}`;
    const restored = change.before ?? null;
    const guard = async (t) => {
      if (collection === "patients" && !restored) {
        const visitIds = referencingVisits(change.recordId, await t.listRecords("visits"));
        if (visitIds.length) throw orphanRefusal(operation, change.recordId, visitIds);
      }
      const current = await t.getRecord(collection, change.recordId);
      if (mismatch(current)) throw refuse();
      if (!restored || (collection === "visits" && current?.patientId !== restored.patientId)) {
        const clinicId = await boundClinic(t);
        const scope = collection === "visits" ? { visitId: change.recordId } : { patientId: change.recordId };
        if (clinicId && (await t.listPhotoAttachments(clinicId, scope)).length) throw photoLinkConflict();
      }
      // #196: a controlled correction can never be reverted away, whichever guard below would otherwise apply.
      const locked = collection === "visits" ? lockedCorrections(droppedPrescriptions([current], [restored])) : [];
      if (locked.length) throw correctionLockRefusal(operation, locked);
      const removed = collection === "visits" ? removedMedications(current, restored) : [];
      if (removed.length && !removalReason) throw removalRefusal(operation, change.recordId, removed);
      const dropped = collection === "visits" && !removed.length ? droppedPrescriptions([current], [restored]) : [];
      if (dropped.length && !reason) throw retentionRefusal(operation, dropped);
      const before = { patients: await t.listRecords("patients"), visits: await t.listRecords("visits") };
      const others = before[collection].filter((record) => record.id !== change.recordId);
      const species = speciesRecoveryProblems(before, { ...before, [collection]: restored ? [...others, restored] : others });
      if (species.length && !reason) throw speciesRefusal(operation, species);
      return { current, removed, dropped, species, before };
    };
    await authority.read(guard);
    await beforeApply?.();
    const actor = providedActor ? normalizeActor(providedActor) : await systemActor("recovery-cli");
    const result = await authority.write(async (t) => {
      const { current, removed, dropped, species, before } = await guard(t);
      const safetySnapshotId = (await snapshotBefore?.(t, before)) ?? null;
      const revisionId = crypto.randomBytes(8).toString("hex");
      const now = new Date();
      const names = changedFieldNames(current, restored);
      const event = buildAuditEvent({
        action: `${change.type}.revert`, outcome: "success", actor, target: { type: change.type, id: change.recordId },
        ...(change.eventId ? { causationId: change.eventId } : {}),
        metadata: { fields: names, fieldCount: names.length, source: "recovery" },
      }, { boundClinicId: await boundClinic(t), now, protectedRevisionRef: revisionId });
      if (restored) await t.putRecord(collection, restored);
      else await t.deleteRecord(collection, change.recordId);
      const committed = await t.insertEvent(event, fingerprint({ operation: "revert", id, eventId: event.eventId }));
      await t.insertRevision({
        revisionId, kind: "revert", collection, recordId: change.recordId, eventId: event.eventId,
        entry: { id: revisionId, at: event.timestamp, source: "recovery", sessionId: null, actor, type: change.type, recordId: change.recordId, before: current, after: restored, eventId: event.eventId, revertOf: id },
      });
      if (dropped.length) await recordForcedRemoval(t, { target: { type: "change", id }, dropped, reason, actor, cause: committed, now });
      if (species.length) await recordForcedSpecies(t, { target: { type: "change", id }, affected: species, reason, actor, cause: committed, now });
      if (removed.length) {
        // One visit.revert_prescription_removed event (count, change and visit id only; never free text) and one
        // protected revision with the operator's reason and every removed entry exactly as it was saved.
        const removalId = crypto.randomBytes(8).toString("hex");
        const target = { type: "change", id };
        const removal = buildAuditEvent({
          action: VISIT_REVERT_PRESCRIPTION_ACTION, outcome: "success", actor, target, requestId: committed.requestId, causationId: committed.eventId,
          scope: { collection: "visits", recordIds: [change.recordId], count: 1, truncated: false },
          metadata: { count: removed.length, source: "recovery" },
        }, { boundClinicId: await boundClinic(t), now, protectedRevisionRef: removalId });
        await t.insertEvent(removal, fingerprint({ operation: VISIT_REVERT_PRESCRIPTION_ACTION, target, eventId: removal.eventId }));
        await t.insertRevision({
          revisionId: removalId, kind: VISIT_REVERT_PRESCRIPTION_REVISION, collection: "visits", recordId: change.recordId, eventId: removal.eventId,
          entry: { id: removalId, at: removal.timestamp, type: VISIT_REVERT_PRESCRIPTION_REVISION, source: "recovery", actor, target, reason: removalReason, entries: removed, causationId: committed.eventId, eventId: removal.eventId },
        });
      }
      return { ...committed, removedPrescriptions: dropped.length, removedMedications: removed.length, forcedSpeciesVisits: species.length, safetySnapshotId };
    }, hooks);
    await projectSafely();
    return result;
  }

  // Compatibility wrappers: callers that only need the record keep the original API.
  const upsertPatient = async (input, context = {}) => (await mutatePatient(input, context)).record;
  const upsertVisit = async (input, context = {}) => (await mutateVisit(input, context)).record;

  // Scheduled (or, from server shutdown, "shutdown") snapshot of the authoritative state (one consistent read).
  // #179: options.fence(t) is checked inside the snapshot's own write transaction (scheduled work claims).
  const snapshot = (trigger = "scheduled", options) => backups.snapshot(trigger, options);

  api = {
    listPatients, listVisits, checkReady, bindClinic, getClinicBinding, findPatient, findPatients, findVersion, upsertPatient, upsertVisit, snapshot,
    mutatePatient, mutateVisit, assignOpenVisit, confirmPatientWeight, appendAuditEvent, listAuditEvents,
    getAgentState, getAgentSwitch, agentPauseAvailable, setAgentState, getCatalogFlagsVersion, processCatalogFlags, listCatalogFlags, acknowledgeCatalogFlag,
    appendAgentMessage, listAgentMessages, listAgentConversations, alertAgentMessageChain, verifyAgentMessages, listControlledSubstanceLog, verifyControlledSubstanceLog, correctPrescription, controlledSubstanceStatus, prescriptionProblem, patientProblem, getAuditHealth, leaseTransaction, renewLease,
    readState, readSnapshotState, listChanges, restoreState, revertChange, backups, ...photoOperations,
    close: () => authority.close(),
  };
  // #139: the authority itself, read-only, for the durable session and workflow state (lib/durableState.js).
  Object.defineProperty(api, "authority", { value: authority, enumerable: true, writable: false, configurable: false });
  // #21 trusted admin-only import surface (scripts/legacy-history-import.js); no HTTP route uses it.
  Object.assign(api, { importLegacyAuditBatch, previewLegacyImportRows, readLegacyHistoryState });
  // #209 trusted operator import surface (scripts/migrate-legacy-json.js); no HTTP or MCP route uses it.
  Object.assign(api, { importLegacyJson });
  return api;
}
