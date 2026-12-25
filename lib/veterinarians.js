// The clinic's veterinarian roster. #138 DB-05: in a running service the roster lives in the clinic database
// (lib/rosterStore.js, audited admin API); agent-home/veterinarians.json is only the one-time import source.
// createVeterinarianRoster() still reads that file for developer tools and tests that inject a file roster.
// It is re-read on every call. Unlike the patient/visit files, a missing or malformed roster is an error.
// This module also holds the roster domain rules shared by both (validation, normalization, DEA masking).

import { promises as fs } from "node:fs";
import path from "node:path";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const DEFAULT_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "agent-home", "veterinarians.json");

// K3 (#51): DEA registration: two letters then seven digits, the last a check digit over the first six.
const DEA_NUMBER = /^[A-Z]{2}\d{7}$/;
export function isValidDeaNumber(value) {
  if (typeof value !== "string" || !DEA_NUMBER.test(value)) return false;
  const d = value.slice(2).split("").map(Number);
  return (d[0] + d[2] + d[4] + 2 * (d[1] + d[3] + d[5])) % 10 === d[6];
}
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const isIsoDate = (value) => typeof value === "string" && ISO_DATE.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

// Why this roster entry cannot prescribe a scheduled drug on date (YYYY-MM-DD, UTC), or null.
export function deaRegistrationProblem(vet, date) {
  const name = vet?.name ?? "the prescribing veterinarian";
  if (!vet?.deaRegistration || !vet?.deaExpiresAt) return `${name} has no DEA registration on the clinic roster`;
  if (vet.deaExpiresAt < date) return `${name}'s DEA registration expired on ${vet.deaExpiresAt}`;
  return null;
}

const Roster = z
  .array(
    z.object({
      id: z.string().min(1).max(50),
      name: z.string().min(1).max(200),
      specialty: z.string().max(200).optional(),
      staffId: z.string().min(1).max(64).optional(),
      deaRegistration: z.string().refine(isValidDeaNumber, { message: "deaRegistration must be two letters and seven digits with a valid DEA check digit" }).optional(),
      deaExpiresAt: z.string().refine(isIsoDate, { message: "deaExpiresAt must be a YYYY-MM-DD date" }).optional(),
    }).refine((vet) => (vet.deaRegistration === undefined) === (vet.deaExpiresAt === undefined), {
      message: "deaRegistration and deaExpiresAt must be given together",
    }),
  )
  .refine((vets) => new Set(vets.map((v) => v.id)).size === vets.length, { message: "veterinarian ids must be unique" });

// Clients see only the message; the cause carries the file path and parse details for server logs.
const rosterError = (message, cause) => Object.assign(new Error(message, { cause }), { status: 500, expose: true });

// Local mode deliberately has no identity-map requirement.
export function validateRosterStaffLinks(roster, env = process.env) {
  if (!env.VET_CLINIC_ID) return;
  const members = JSON.parse(env.VET_STAFF_MEMBERS || '[]');
  const ids = new Set(members.map((member) => member.id));
  const linked = new Set();
  for (const vet of roster) {
    if (!vet.staffId) continue;
    if (!ids.has(vet.staffId)) throw rosterError(`Invalid veterinarian staffId: ${vet.staffId} is not in VET_STAFF_MEMBERS`);
    if (linked.has(vet.staffId)) throw rosterError(`Invalid veterinarian staffId: ${vet.staffId} is mapped twice`);
    linked.add(vet.staffId);
  }
}

export function createVeterinarianRoster({ path: rosterPath = DEFAULT_PATH } = {}) {
  async function list() {
    let parsed;
    try {
      parsed = Roster.safeParse(JSON.parse(await fs.readFile(rosterPath, "utf8")));
    } catch (err) {
      throw rosterError("Cannot read veterinarian roster", new Error(`${rosterPath}: ${err.message}`));
    }
    if (!parsed.success) {
      throw rosterError(`Invalid veterinarian roster: ${parsed.error.issues.map((i) => i.message).join("; ")}`, new Error(rosterPath));
    }
    return parsed.data;
  }

  async function get(id) {
    return (await list()).find((v) => v.id === id) ?? null;
  }

  // Synchronous startup check; normal requests continue to re-read asynchronously.
  function listSync() {
    try { return Roster.parse(JSON.parse(readFileSync(rosterPath, "utf8"))); }
    catch (error) { throw rosterError("Invalid veterinarian roster", error); }
  }
  return { list, get, listSync };
}

// ---- #138 DB-05 roster domain rules (no storage, no HTTP) ----

// The editable fields, in display order. id, revision and timestamps are server-owned.
export const ROSTER_FIELDS = Object.freeze(["name", "specialty", "staffId", "deaRegistration", "deaExpiresAt", "active"]);
const STAFF_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i; // the VET_STAFF_MEMBERS id rule (lib/clinicIdentity.js)
const VET_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,49}$/;
const CONTROL = /[\p{Cc}\p{Cf}]/u;

// Messages name the field and the rule, never the submitted value.
export class RosterValidationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "RosterValidationError";
    this.status = status;
    this.expose = true;
  }
}
const invalid = (message) => { throw new RosterValidationError(message); };
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => value.normalize("NFC").replace(/\s+/gu, " ").trim();

function optionalText(value, field, max) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") invalid(`${field} must be text`);
  const cleaned = text(value);
  if (CONTROL.test(cleaned)) invalid(`${field} must not contain control characters`);
  if (cleaned.length > max) invalid(`${field} must be at most ${max} characters`);
  return cleaned || null;
}

// Returns the complete editable record. options.existing is the stored entry an edit is merged over.
export function normalizeVeterinarianInput(input, { existing = null } = {}) {
  if (!plain(input)) invalid("A veterinarian must be an object");
  for (const key of Object.keys(input)) {
    if (key === "id") invalid("id cannot be set or changed");
    if (!ROSTER_FIELDS.includes(key)) invalid(`Unknown veterinarian field: ${/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(key) ? key : "(invalid name)"}`);
  }
  const merged = { ...(existing ? Object.fromEntries(ROSTER_FIELDS.map((field) => [field, existing[field] ?? null])) : { active: true }), ...input };
  if (typeof merged.name !== "string" || !text(merged.name)) invalid("name is required");
  const name = text(merged.name);
  if (CONTROL.test(merged.name)) invalid("name must not contain control characters");
  if (name.length > 200) invalid("name must be 1 to 200 characters");
  const specialty = optionalText(merged.specialty, "specialty", 200);
  let staffId = merged.staffId === undefined || merged.staffId === null || merged.staffId === "" ? null : merged.staffId;
  if (staffId !== null && (typeof staffId !== "string" || !STAFF_ID.test(staffId.trim()))) invalid("staffId must be a staff identifier (letters, digits, - or _)");
  staffId = staffId?.trim() ?? null;
  const dea = merged.deaRegistration === undefined || merged.deaRegistration === null || merged.deaRegistration === "" ? null
    : typeof merged.deaRegistration === "string" ? merged.deaRegistration.trim().toUpperCase() : invalid("deaRegistration must be text");
  const expires = merged.deaExpiresAt === undefined || merged.deaExpiresAt === null || merged.deaExpiresAt === "" ? null : merged.deaExpiresAt;
  if ((dea === null) !== (expires === null)) invalid("deaRegistration and deaExpiresAt must be given together");
  if (dea !== null && !isValidDeaNumber(dea)) invalid("deaRegistration must be two letters and seven digits with a valid DEA check digit");
  if (expires !== null && !isIsoDate(expires)) invalid("deaExpiresAt must be a YYYY-MM-DD date");
  if (typeof merged.active !== "boolean") invalid("active must be true or false");
  return { name, specialty, staffId, deaRegistration: dea, deaExpiresAt: expires, active: merged.active };
}

// The last two digits only, so a registration can be recognised by its holder but not reused.
export const maskDea = (value) => (typeof value === "string" && value.length > 2 ? `${"*".repeat(value.length - 2)}${value.slice(-2)}` : null);
export const maskedRosterView = (vet) => ({ ...vet, deaRegistration: maskDea(vet?.deaRegistration) });
export const rosterChangeFields = (before, after) => ROSTER_FIELDS.filter((field) => (before?.[field] ?? null) !== (after?.[field] ?? null)).sort();
export const newVeterinarianId = (random = randomBytes) => `vet-${random(8).toString("hex")}`;

// The one-time import source: the #51 roster schema plus stable-id and staffId uniqueness. Fail closed, value-free.
export function parseLegacyRoster(source) {
  let rows;
  try { rows = JSON.parse(source); } catch { invalid("The legacy veterinarian roster is not valid JSON"); }
  if (!Array.isArray(rows)) invalid("The legacy veterinarian roster must be a JSON array");
  const ids = new Set();
  const staff = new Set();
  return rows.map((row, index) => {
    const at = `row ${index + 1}`;
    if (!plain(row)) invalid(`${at}: must be an object`);
    if (typeof row.id !== "string" || !VET_ID.test(row.id)) invalid(`${at}: id must be 1 to 50 letters, digits, ".", "-" or "_"`);
    if (ids.has(row.id)) invalid(`duplicate veterinarian id at ${at}`);
    const { id, ...fields } = row;
    let vet;
    try { vet = normalizeVeterinarianInput(fields); } catch (error) { invalid(`${at}: ${error.message}`); }
    if (vet.staffId && staff.has(vet.staffId)) invalid(`duplicate staffId at ${at}`);
    ids.add(id);
    if (vet.staffId) staff.add(vet.staffId);
    return { id, ...vet };
  });
}
