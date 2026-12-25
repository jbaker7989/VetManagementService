// #138 DB-05 unit: roster domain rules in isolation (no storage, no HTTP). Synthetic data only; the DEA numbers are
// fabricated values with a valid check digit (the #51 fixtures).
import test from "node:test";
import assert from "node:assert/strict";
import {
  ROSTER_FIELDS, RosterValidationError, deaRegistrationProblem, maskDea, maskedRosterView, newVeterinarianId,
  normalizeVeterinarianInput, parseLegacyRoster, rosterChangeFields,
} from "../lib/veterinarians.js";

const DEA = "AN1234563";
const rejects = (input, pattern, options) => assert.throws(() => normalizeVeterinarianInput(input, options),
  (error) => error instanceof RosterValidationError && error.status === 400 && error.expose === true && pattern.test(error.message)
    && !error.message.includes(DEA) && !error.message.includes("AB1234560"));

test("unit AC1: a new entry is normalized (NFC, trimmed, collapsed whitespace) and optional fields become null", () => {
  const vet = normalizeVeterinarianInput({ name: "  Dr.  José   Alvarez ", specialty: " Dentistry  ", staffId: "vet-7" });
  assert.deepEqual(vet, { name: "Dr. José Alvarez", specialty: "Dentistry", staffId: "vet-7", deaRegistration: null, deaExpiresAt: null, active: true });
  assert.equal(vet.name.normalize("NFC"), vet.name);
  assert.deepEqual(ROSTER_FIELDS, ["name", "specialty", "staffId", "deaRegistration", "deaExpiresAt", "active"]);
  // An empty optional field clears it; the DEA pair may be set together.
  assert.deepEqual(normalizeVeterinarianInput({ name: "Dr. A", specialty: "", deaRegistration: ` ${DEA} `, deaExpiresAt: "2030-01-31" }),
    { name: "Dr. A", specialty: null, staffId: null, deaRegistration: DEA, deaExpiresAt: "2030-01-31", active: true });
});

test("unit AC1/AC2: required fields, formats, the DEA check digit and pair rule are enforced without echoing values", () => {
  rejects({}, /name is required/);
  rejects({ name: "   " }, /name is required/);
  rejects({ name: "x".repeat(201) }, /name must be 1 to 200 characters/);
  rejects({ name: "Dr.\u0000Null" }, /name must not contain control characters/);
  rejects({ name: "Dr. A", specialty: "s".repeat(201) }, /specialty must be at most 200 characters/);
  rejects({ name: "Dr. A", staffId: "bad id!" }, /staffId must be a staff identifier/);
  rejects({ name: "Dr. A", deaRegistration: "AB1234560", deaExpiresAt: "2030-01-01" }, /deaRegistration must be two letters and seven digits with a valid DEA check digit/);
  rejects({ name: "Dr. A", deaRegistration: DEA }, /deaRegistration and deaExpiresAt must be given together/);
  rejects({ name: "Dr. A", deaExpiresAt: "2030-01-01" }, /deaRegistration and deaExpiresAt must be given together/);
  rejects({ name: "Dr. A", deaRegistration: DEA, deaExpiresAt: "2030-02-30" }, /deaExpiresAt must be a YYYY-MM-DD date/);
  rejects({ name: "Dr. A", active: "yes" }, /active must be true or false/);
  rejects({ name: "Dr. A", role: "admin" }, /Unknown veterinarian field: role/);
  rejects({ name: "Dr. A", clinicId: "south" }, /Unknown veterinarian field: clinicId/);
  rejects(null, /must be an object/);
  rejects([], /must be an object/);
});

test("unit AC2: ids are server-generated and immutable; an edit merges over the stored entry", () => {
  rejects({ id: "vet-001", name: "Dr. A" }, /id cannot be set or changed/);
  const existing = { id: "vet-001", name: "Dr. Priya Nair", specialty: "General practice", staffId: null, deaRegistration: DEA, deaExpiresAt: "2099-12-31", active: true };
  rejects({ id: "vet-002" }, /id cannot be set or changed/, { existing });
  assert.deepEqual(normalizeVeterinarianInput({ specialty: "Surgery" }, { existing }),
    { name: "Dr. Priya Nair", specialty: "Surgery", staffId: null, deaRegistration: DEA, deaExpiresAt: "2099-12-31", active: true });
  // Deactivation is an ordinary, reversible edit; clearing the DEA pair together is allowed.
  assert.equal(normalizeVeterinarianInput({ active: false }, { existing }).active, false);
  assert.deepEqual(normalizeVeterinarianInput({ deaRegistration: null, deaExpiresAt: null }, { existing }).deaRegistration, null);
  rejects({ deaRegistration: null }, /must be given together/, { existing });
  const ids = new Set(Array.from({ length: 50 }, () => newVeterinarianId()));
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, /^vet-[0-9a-f]{16}$/);
});

test("unit AC3: DEA numbers are masked everywhere a value could be shown; diffs name fields only", () => {
  assert.equal(maskDea(DEA), "*******63");
  assert.equal(maskDea(null), null);
  assert.equal(maskDea(undefined), null);
  const before = { id: "vet-001", name: "Dr. A", specialty: null, staffId: null, deaRegistration: null, deaExpiresAt: null, active: true };
  const after = { ...before, specialty: "Surgery", deaRegistration: DEA, deaExpiresAt: "2031-05-01", active: false };
  assert.deepEqual(rosterChangeFields(before, after), ["active", "deaExpiresAt", "deaRegistration", "specialty"]);
  assert.deepEqual(rosterChangeFields(after, after), []);
  const view = maskedRosterView(after);
  assert.equal(view.deaRegistration, "*******63");
  assert.equal(JSON.stringify(view).includes(DEA), false);
  assert.equal(view.deaExpiresAt, "2031-05-01");
});

test("unit AC1 (#51 boundary): a DEA registration is valid through its expiry date and expired the day after", () => {
  const vet = { name: "Dr. A", deaRegistration: DEA, deaExpiresAt: "2026-12-25" };
  assert.equal(deaRegistrationProblem(vet, "2026-12-24"), null, "future");
  assert.equal(deaRegistrationProblem(vet, "2026-12-25"), null, "exactly the expiry date");
  assert.match(deaRegistrationProblem(vet, "2026-12-26"), /expired on 2026-12-25/);
  assert.match(deaRegistrationProblem({ name: "Dr. B" }, "2026-12-25"), /no DEA registration/);
});

test("unit AC4: the legacy JSON import is parsed fail-closed: duplicates, malformed rows and bad JSON write nothing", () => {
  const rows = parseLegacyRoster(JSON.stringify([{ id: "vet-001", name: " Dr. A " }, { id: "vet-002", name: "Dr. B", deaRegistration: DEA, deaExpiresAt: "2099-12-31" }]));
  assert.deepEqual(rows.map((row) => [row.id, row.name, row.deaRegistration]), [["vet-001", "Dr. A", null], ["vet-002", "Dr. B", DEA]]);
  assert.deepEqual(parseLegacyRoster("[]"), []);
  const fails = (text, pattern) => assert.throws(() => parseLegacyRoster(text), (error) => error instanceof RosterValidationError && pattern.test(error.message) && !error.message.includes(DEA));
  fails("{not json", /not valid JSON/);
  fails(JSON.stringify({ id: "vet-001" }), /must be a JSON array/);
  fails(JSON.stringify([{ id: "vet-001", name: "A" }, { id: "vet-001", name: "B" }]), /duplicate veterinarian id at row 2/);
  fails(JSON.stringify([{ id: "vet-001", name: "A", staffId: "s1" }, { id: "vet-002", name: "B", staffId: "s1" }]), /duplicate staffId at row 2/);
  fails(JSON.stringify([{ id: "vet-001", name: "A", deaRegistration: "AB1234560", deaExpiresAt: "2099-12-31" }]), /row 1: deaRegistration must be two letters/);
  fails(JSON.stringify([{ id: "bad id", name: "A" }]), /row 1: id must be/);
});
