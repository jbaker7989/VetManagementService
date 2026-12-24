// The clinic's veterinarian roster: reference data an administrator edits by hand in
// agent-home/veterinarians.json. It is re-read on every call so edits apply without a restart.
// Unlike the patient/visit files, a missing or malformed roster is an error, never an empty list.

import { promises as fs } from "node:fs";
import path from "node:path";
import { readFileSync } from "node:fs";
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
