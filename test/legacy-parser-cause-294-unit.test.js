// #294 unit: the strict legacy parsers (parseCollection for patients.json / visits.json, parseChanges for the change
// logs) refuse bad JSON with LEGACY_INVALID and keep at most the parser's position: never the parser's message, which
// quotes source text. util.inspect at full depth and JSON.stringify of each error hold no fixture value.
// Synthetic data only: the canary "Zq7x" stands in for a patient value.
import test from "node:test";
import assert from "node:assert/strict";
import util from "node:util";
import * as legacy from "../lib/storage/legacyImport.js";

const CANARY = "Zq7x";
const bytes = (text) => Buffer.from(text, "utf8");

function refusal(fn) {
  try { fn(); } catch (error) {
    assert.equal(error?.code, "LEGACY_INVALID", `a LEGACY_INVALID refusal, not ${error}`);
    return error;
  }
  assert.fail("expected a LEGACY_INVALID refusal");
}

// Everything a caller could log: full-depth inspect, JSON, the stack and every own property of every cause.
function assertValueFree(error, values = [CANARY]) {
  const views = [util.inspect(error, { depth: Infinity, showHidden: true }), JSON.stringify(error), String(error.stack)];
  for (const value of values) for (const view of views) assert.ok(!view.includes(value), `no "${value}" in ${view}`);
  for (const view of views) assert.ok(!/is not valid JSON|Unexpected token|SyntaxError/.test(view), `no parser text in ${view}`);
  assert.equal(error.cause, undefined, "no cause");
}

// A position is numbers plus the fixed source file name, never text from the source.
function assertNumericPosition(position, file) {
  assert.equal(position.file, file);
  for (const [key, value] of Object.entries(position)) if (key !== "file") assert.ok(Number.isSafeInteger(value) && value >= 0, `${key} is a number`);
}

test("#294 unit AC1/AC2: parseCollection drops a parser message that quotes the source", () => {
  for (const name of ["patients", "visits"]) {
    const error = refusal(() => legacy.parseCollection(name, bytes(`[{"id":"r-1","name":${CANARY}}]`)));
    assert.equal(error.code, "LEGACY_INVALID");
    assert.equal(error.message, `Invalid ${name} collection`);
    assertValueFree(error);
    // V8's quoting message has no position, so none is kept: there is nothing to parse safely.
    if (error.position) assertNumericPosition(error.position, `${name}.json`);
  }
});

test("#294 unit AC1: parseCollection keeps the parser's position as numbers only", () => {
  const error = refusal(() => legacy.parseCollection("patients", bytes(`[\n  {"id":"r-1","name":"${CANARY}" "x"}\n]`)));
  assert.equal(error.code, "LEGACY_INVALID");
  assertValueFree(error);
  assert.deepEqual(error.position, { file: "patients.json", offset: 30, line: 2, column: 29 });
  assert.equal(JSON.stringify(error.position), '{"file":"patients.json","offset":30,"line":2,"column":29}');
});

test("#294 unit AC1: position text inside a quoted snippet is never taken as the position", () => {
  const error = refusal(() => legacy.parseCollection("visits", bytes(`["in JSON at position 3 (line 9 column 9)", ${CANARY}]`)));
  assertValueFree(error);
  assert.equal(error.position?.offset, undefined);
  assert.equal(error.position?.line, undefined);
});

test("#294 unit AC1/AC2: truncated input and validator refusals hold no fixture value", () => {
  assertValueFree(refusal(() => legacy.parseCollection("patients", bytes(`[{"id":"r-1","name":"${CANARY}"`))));
  // Validator and duplicate refusals have fixed messages; the record values never reach the error.
  const invalidId = refusal(() => legacy.parseCollection("patients", bytes(`[{"id":"${CANARY} not an id","name":"Synthetic Biscuit"}]`)));
  assert.equal(invalidId.code, "LEGACY_INVALID");
  assertValueFree(invalidId, [CANARY, "Synthetic Biscuit"]);
  const badVisit = refusal(() => legacy.parseCollection("visits", bytes(`[{"id":"v-1","costs":[{"amount":"${CANARY}"}]}]`)));
  assertValueFree(badVisit);
});

test("#294 unit AC1/AC2: parseChanges keeps only the file and line number of a bad entry", () => {
  const log = `{"id":"c-1"}\n\n{"id":"c-2","note":${CANARY}}\n`;
  const error = refusal(() => legacy.parseChanges(bytes(log), "changes.1.jsonl"));
  assert.equal(error.code, "LEGACY_INVALID");
  assert.equal(error.message, "Invalid legacy change log");
  assertValueFree(error);
  assert.deepEqual(error.position, { file: "changes.1.jsonl", line: 3 });
  // A structurally wrong entry is refused at its line too, with no value.
  const noId = refusal(() => legacy.parseChanges(bytes(`{"id":"c-1"}\n{"note":"${CANARY}"}\n`), "changes.jsonl"));
  assertValueFree(noId);
  assert.deepEqual(noId.position, { file: "changes.jsonl", line: 2 });
  // Valid logs still parse, blank lines skipped.
  assert.deepEqual(legacy.parseChanges(bytes(`{"id":"c-1"}\n\n{"id":"c-2"}\n`), "changes.jsonl").map(({ id }) => id), ["c-1", "c-2"]);
});
