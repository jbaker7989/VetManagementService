// #87 (K3): only errors marked safe to show reach staff, the model or MCP clients; everything else gets fixed text,
// and the operator log gets a closed reason code. Unit tests for lib/publicError.js.
import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { PUBLIC_CODES, REASON_CODES, publicMessage, reasonCode } from "../lib/publicError.js";
import { StorageError } from "../lib/storage/errors.js";
import { PrescriptionRecordError } from "../lib/prescriptions.js";

const IOERR = "SQLITE_IOERR: /var/lib/vetscribe/clinic.db disk I/O error";
const FALLBACK = "Something went wrong.";

test("unit AC1: an unmarked internal error returns the fixed fallback, never its text", () => {
  for (const err of [new Error(IOERR), new TypeError(IOERR), Object.assign(new Error(IOERR), { code: "ERR_SQLITE_ERROR", errcode: 10 })]) {
    const shown = publicMessage(err, FALLBACK);
    assert.equal(shown, FALLBACK);
    assert.doesNotMatch(shown, /SQLITE_IOERR|\/var\/lib/);
  }
  for (const value of [undefined, null, "SQLITE_IOERR: /var/lib/x", 42, { message: IOERR }]) assert.equal(publicMessage(value, FALLBACK), FALLBACK);
  // expose must be exactly true; a truthy string or a message that is not a string is not enough.
  assert.equal(publicMessage(Object.assign(new Error(IOERR), { expose: "yes" }), FALLBACK), FALLBACK);
  assert.equal(publicMessage({ expose: true, message: { path: "/var/lib" } }, FALLBACK), FALLBACK);
});

test("unit AC1: exposed errors and allowlisted codes keep their message", () => {
  assert.equal(publicMessage(new StorageError("Clinic storage unavailable"), FALLBACK), "Clinic storage unavailable");
  assert.equal(publicMessage(new PrescriptionRecordError("Prescriber is not on the roster"), FALLBACK), "Prescriber is not on the roster");
  assert.equal(publicMessage(Object.assign(new Error("Stopped: too many tools"), { code: "TOOL_LIMIT" }), FALLBACK), "Stopped: too many tools");
  assert.equal(publicMessage(Object.assign(new Error("name is required"), { code: "VALIDATION" }), FALLBACK), "name is required");
  assert.equal(publicMessage(Object.assign(new Error("Invalid upload"), { expose: true }), FALLBACK), "Invalid upload");
  assert.ok(Object.isFrozen(PUBLIC_CODES) || PUBLIC_CODES instanceof Set);
  for (const code of ["PRESCRIPTION_RECORD_INCOMPLETE", "TOOL_LIMIT", "VALIDATION"]) assert.ok(PUBLIC_CODES.has(code), code);
});

test("unit AC1: zod validation errors show their field-level issues", () => {
  const result = z.object({ name: z.string(), species: z.enum(["dog", "cat"]) }).strict().safeParse({ name: 4, species: "cow" });
  const shown = publicMessage(result.error, FALLBACK);
  assert.match(shown, /^name: /);
  assert.match(shown, /species: /);
  assert.doesNotMatch(shown, /\[|\{/, "issues are worded, not a JSON dump");
});

test("unit AC1: reasonCode returns a closed, value-free code", () => {
  const cases = [
    [new Error(IOERR), "io_error"],
    [Object.assign(new Error("x"), { code: "SQLITE_FULL" }), "io_error"],
    [Object.assign(new Error("x"), { code: "ENOSPC" }), "io_error"],
    [new StorageError("Clinic storage unavailable"), "storage_unavailable"],
    [new StorageError("busy", { code: "STORAGE_BUSY" }), "storage_busy"],
    [new PrescriptionRecordError("missing"), "validation"],
    [z.string().safeParse(1).error, "validation"],
    [Object.assign(new Error("x"), { code: "TOOL_LIMIT" }), "tool_limit"],
    [Object.assign(new Error("x"), { status: 409 }), "conflict"],
    [Object.assign(new Error("x"), { status: 403 }), "permission_denied"],
    [Object.assign(new Error("x"), { status: 404 }), "not_found"],
    [Object.assign(new Error("x"), { name: "AbortError" }), "timeout"],
    [Object.assign(new Error("x"), { code: "ETIMEDOUT" }), "timeout"],
    [new Error("provider said https://api.example/v1 401"), "internal"],
    [undefined, "internal"],
    ["string", "internal"],
  ];
  for (const [err, expected] of cases) {
    const code = reasonCode(err);
    assert.equal(code, expected, String(err?.message ?? err));
    assert.ok(REASON_CODES.includes(code));
  }
  assert.ok(Object.isFrozen(REASON_CODES));
});

test("unit AC1: a hidden error is logged once with its reason code and a bounded, single-line detail", () => {
  const lines = [];
  const err = new Error(`${IOERR}\nsecond line ${"x".repeat(1000)}`);
  assert.equal(publicMessage(err, FALLBACK, { context: "upload confirm", log: (line) => lines.push(line) }), FALLBACK);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^upload confirm: hidden from client \(io_error\): SQLITE_IOERR/);
  assert.doesNotMatch(lines[0], /\n/);
  assert.ok(lines[0].length < 400);
  // Shown errors are not logged as hidden.
  publicMessage(new StorageError("Clinic storage unavailable"), FALLBACK, { context: "x", log: (line) => lines.push(line) });
  assert.equal(lines.length, 1);
});
