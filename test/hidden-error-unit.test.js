import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { publicMessage } from "../lib/publicError.js";
import { INTERNAL_URL, LEAK, PATIENT, PG_URL, hiddenFault } from "./helpers/hidden-error-fixture.js";

const id = "e1552d3b-f365-49a8-b40d-b150f687d66c";
const fallback = "The clinic records could not be updated.";

test("#252 AC1–AC3 unit: hidden diagnostics contain only reviewed metadata", () => {
  const pgError = Object.assign(new TypeError(PG_URL), {
    code: "23505", stack: "SYNTHETIC_PRIVATE stack", detail: PATIENT, where: INTERNAL_URL, hint: PG_URL,
  });
  const custom = new (class SYNTHETIC_PRIVATE extends Error {})(PATIENT);
  custom.name = "SYNTHETIC_PRIVATE";
  custom.code = "ESYNTHETICPRIVATE";
  const cases = [
    [hiddenFault("save"), "io_error", "Error", "EIO"],
    [Object.assign(new Error(INTERNAL_URL), { code: "ECONNRESET" }), "internal", "Error", "ECONNRESET"],
    [pgError, "internal", "TypeError", "23505"],
    [new AggregateError([pgError], PATIENT, { cause: hiddenFault("root") }), "internal", "AggregateError"],
    [custom, "internal", "Error"],
    [PATIENT, "internal", "NonError"],
    [{ message: PATIENT, name: "SYNTHETIC_PRIVATE", stack: INTERNAL_URL, cause: pgError }, "internal", "NonError"],
    [null, "internal", "NonError"],
  ];
  for (const [error, reason, errorClass, code] of cases) {
    const lines = [];
    assert.equal(publicMessage(error, fallback, {
      log: (line) => lines.push(line), context: "approval apply", correlationId: id,
    }), fallback);
    assert.doesNotMatch(lines.join("\n"), LEAK);
    assert.deepEqual(lines, [
      `approval apply: hidden from client (${reason}) class=${errorClass}${code ? ` code=${code}` : ""} correlationId=${id}`,
    ]);
  }
});

test("#252 AC1–AC3 unit: misleading metadata is dropped and public responses remain exact", () => {
  const lines = [];
  const options = { log: (line) => lines.push(line), context: "upload row", correlationId: INTERNAL_URL };
  const poisoned = Object.assign(new Error(PATIENT), { name: PATIENT, code: "EIO\nSYNTHETIC_PRIVATE" });
  assert.equal(publicMessage(poisoned, fallback, options), fallback);
  assert.equal(publicMessage(Object.assign(new Error("Try again later."), { expose: true }), fallback, options), "Try again later.");
  assert.equal(publicMessage(Object.assign(new Error("field is required"), { code: "VALIDATION" }), fallback, options), "field is required");
  const invalid = z.object({ name: z.string() }).safeParse({ name: 252 }).error;
  assert.equal(publicMessage(invalid, fallback, options), "name: Invalid input: expected string, received number");
  assert.doesNotMatch(lines.join("\n"), LEAK);
  assert.deepEqual(lines, ["upload row: hidden from client (internal) class=Error"]);
});
