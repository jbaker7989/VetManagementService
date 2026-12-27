// #263 UNIT: the opt-in upload-preview diagnostics in public/diagnostics.js, through the real tslog package.
// No DOM: storage, clock and the tslog loader are injected.
import test from "node:test";
import assert from "node:assert/strict";
import * as tslog from "tslog";
import { createUploadDiagnostics, diagnosticsEnabled, sanitizeFields } from "../public/diagnostics.js";

const storageWith = (value) => ({ getItem: (key) => (key === "vetDiagnostics" ? value : null) });
const steppingClock = (...readings) => { let i = 0; return () => readings[Math.min(i++, readings.length - 1)]; };
const SENSITIVE = ["Rowan Example", "555-0167", "Secret Pip", "owner-records.csv", "staff-old", "name,species", '"content"'];

test("263 unit (AC4): diagnostics are off unless vetDiagnostics is \"upload\", and off never loads tslog", async () => {
  for (const value of [null, "", "1", "true", "UPLOAD", "upload,chat"]) assert.equal(diagnosticsEnabled(storageWith(value)), false, String(value));
  assert.equal(diagnosticsEnabled(storageWith("upload")), true);
  assert.equal(diagnosticsEnabled({ getItem() { throw new Error("storage blocked"); } }), false, "blocked storage means off");
  let loads = 0;
  const target = {};
  const off = createUploadDiagnostics({ storage: storageWith(null), loadTslog: async () => { loads++; return tslog; }, target });
  assert.equal(off.enabled, false);
  const trace = off.flow("upload");
  trace("file.read.start", { bytes: 3 });
  await off.ready;
  assert.equal(loads, 0, "tslog is not loaded when diagnostics are off");
  assert.equal(target.__vetDiagnostics, undefined, "nothing is recorded on the page");
});

test("263 unit (AC1): phase events go through tslog in order with seq, atMs, sinceStartMs and sincePrevMs", async () => {
  const target = {};
  const records = [];
  let loads = 0;
  let clock = 100;
  const diagnostics = createUploadDiagnostics({
    storage: storageWith("upload"), now: () => clock, target,
    loadTslog: async () => { loads++; return tslog; }, onRecord: (record) => records.push(record),
  });
  assert.equal(diagnostics.enabled, true);
  const trace = diagnostics.flow("upload");
  trace("file.read.start", { bytes: 24 });
  clock = 130.25;
  assert.equal(target.__vetDiagnostics.snapshot().events.length, 1, "a phase marked before tslog has loaded is kept at once");
  assert.equal(target.__vetDiagnostics.snapshot().tslog, "loading");
  await diagnostics.ready;
  assert.equal(loads, 1);
  assert.equal(target.__vetDiagnostics.snapshot().tslog, "ready");
  trace("file.read.finish", { bytes: 24 });
  clock = 4100.5;
  trace("upload.request.start");
  const events = target.__vetDiagnostics.events;
  assert.deepEqual(events.map((e) => [e.seq, e.flow, e.run, e.phase]), [[1, "upload", 1, "file.read.start"], [2, "upload", 1, "file.read.finish"], [3, "upload", 1, "upload.request.start"]]);
  assert.deepEqual(events.map((e) => [e.atMs, e.sinceStartMs, e.sincePrevMs]), [[100, 0, 0], [130.3, 30.3, 30.3], [4100.5, 4000.5, 3970.3]],
    "page-clock timestamps (virtual time under the harness), rounded to 0.1 ms");
  assert.equal(events[0].bytes, 24);
  assert.equal(records.length, 3, "every event is a tslog record");
  assert.equal(records[0]._logMeta.name, "vet-diagnostics", "records come from the named tslog logger");
  const second = diagnostics.flow("upload");
  second("file.read.start", { bytes: 1 });
  assert.equal(events.at(-1).run, 2, "each upload is its own run");
  assert.equal(events.at(-1).sinceStartMs, 0);
});

test("263 unit (AC3): sanitizeFields keeps only allow-listed numeric, boolean and enumerated values", () => {
  assert.deepEqual(sanitizeFields({
    bytes: 24, httpStatus: 200, ok: true, events: 3, chunks: 1, rows: 2, rejected: 0,
    eventType: "preview", errorName: "NotReadableError",
    content: "name,species\nSecret Pip,cat", fileName: "owner-records.csv", sessionId: "staff-old",
    owner: { name: "Rowan Example" }, payload: { content: "x" }, url: "/api/actions?sessionId=staff-old",
  }), { bytes: 24, httpStatus: 200, ok: true, events: 3, chunks: 1, rows: 2, rejected: 0, eventType: "preview", errorName: "NotReadableError" });
  assert.deepEqual(sanitizeFields({ bytes: "24", rows: Number.NaN, ok: "yes", httpStatus: -1, events: 1.5 }), {}, "wrong types and impossible numbers are dropped");
  assert.deepEqual(sanitizeFields({ eventType: "Rowan Example", errorName: "Error: Secret Pip" }), { eventType: "other", errorName: "other" },
    "free text is never copied into an enumerated field");
  assert.deepEqual(sanitizeFields(undefined), {});
});

test("263 unit (AC3): stored events carry no tslog metadata, file contents, names, session IDs or payloads", async () => {
  const target = {};
  const diagnostics = createUploadDiagnostics({ storage: storageWith("upload"), now: steppingClock(1), target, loadTslog: async () => tslog });
  await diagnostics.ready;
  const trace = diagnostics.flow("upload");
  trace("file.read.finish", { bytes: 28, content: "name,species\nSecret Pip,cat", fileName: "owner-records.csv" });
  trace("upload.stream.event", { eventType: "session", sessionId: "staff-old" });
  trace("upload.stream.event", { eventType: "Rowan Example" });
  trace("preview.render.start", { rows: 1, patients: [{ name: "Secret Pip", owner: { name: "Rowan Example", phone: "555-0167" } }] });
  trace("upload.request.start", { body: JSON.stringify({ filename: "owner-records.csv", content: "name,species" }) });
  const stored = JSON.stringify(target.__vetDiagnostics.events);
  for (const value of SENSITIVE) assert.ok(!stored.includes(value), `${value} is not recorded`);
  assert.ok(!stored.includes("_logMeta") && !stored.includes("hostname"), "tslog's host and code-path metadata is not kept");
  assert.equal(target.__vetDiagnostics.events[2].eventType, "other");
  assert.throws(() => trace("Rowan Example"), /unknown diagnostics phase/, "phase names are fixed, never caller text");
});

test("263 unit (AC4/AC6): start-up never waits for tslog, and a tslog that fails to load keeps the phases without throwing", async () => {
  const target = {};
  const diagnostics = createUploadDiagnostics({ storage: storageWith("upload"), now: steppingClock(5, 9), target, loadTslog: async () => { throw new TypeError("module fetch failed"); } });
  assert.equal(typeof diagnostics.ready?.then, "function", "returned at once, not as a promise the app must await");
  const trace = diagnostics.flow("upload");
  trace("file.read.start", { bytes: 2 });
  await diagnostics.ready;
  trace("file.read.finish", { bytes: 2 });
  const snapshot = target.__vetDiagnostics.snapshot();
  assert.equal(snapshot.tslog, "failed");
  assert.deepEqual(snapshot.events.map((e) => [e.phase, e.atMs, e.sincePrevMs]), [["file.read.start", 5, 0], ["file.read.finish", 9, 4]]);
});

// #263 AC7: actionable phase status and location.
const SOURCES = { "file.read": "public/app.js#handleFile", "upload.request": "public/app.js#readStream", "upload.stream": "public/app.js#readStream", "preview.render": "public/app.js#showPreview" };

test("263 unit (AC7): every phase carries span, status and source, terminals carry durationMs, and unfinished spans are reported pending", async () => {
  const target = {};
  const diagnostics = createUploadDiagnostics({ storage: storageWith("upload"), now: steppingClock(10, 12.5, 20, 520, 520, 521, 530, 9000), target, loadTslog: async () => tslog });
  await diagnostics.ready;
  const trace = diagnostics.flow("upload");
  trace("file.read.start", { bytes: 4 });
  trace("file.read.finish", { bytes: 4 });
  trace("upload.request.start");
  trace("upload.response", { httpStatus: 200, ok: true });
  trace("upload.stream.start");
  trace("upload.stream.event", { eventType: "session" });
  trace("preview.render.start", { rows: 1 });
  const events = target.__vetDiagnostics.events;
  assert.deepEqual(events.map((e) => [e.phase, e.span, e.status, e.source]), [
    ["file.read.start", "file.read", "start", SOURCES["file.read"]],
    ["file.read.finish", "file.read", "success", SOURCES["file.read"]],
    ["upload.request.start", "upload.request", "start", SOURCES["upload.request"]],
    ["upload.response", "upload.request", "success", SOURCES["upload.request"]],
    ["upload.stream.start", "upload.stream", "start", SOURCES["upload.stream"]],
    ["upload.stream.event", "upload.stream", "event", SOURCES["upload.stream"]],
    ["preview.render.start", "preview.render", "start", SOURCES["preview.render"]],
  ]);
  assert.deepEqual(events.map((e) => e.durationMs), [undefined, 2.5, undefined, 500, undefined, undefined, undefined], "a terminal carries the time since its own start");
  const { pending } = target.__vetDiagnostics.snapshot();
  assert.deepEqual(pending, [
    { flow: "upload", run: 1, span: "upload.stream", phase: "upload.stream.pending", status: "pending", source: SOURCES["upload.stream"], startedAtMs: 520, elapsedMs: 8480 },
    { flow: "upload", run: 1, span: "preview.render", phase: "preview.render.pending", status: "pending", source: SOURCES["preview.render"], startedAtMs: 530, elapsedMs: 8470 },
  ], "spans that started and never finished are explicit pending markers, measured to the snapshot");

  const refused = diagnostics.flow("upload");
  refused("upload.request.start");
  refused("upload.response", { httpStatus: 500, ok: false });
  assert.equal(events.at(-1).status, "fail", "a non-OK response is a failed request");
  assert.ok(!target.__vetDiagnostics.snapshot().pending.some((p) => p.run === 2), "a failed span is no longer pending");
});

function errorWithStack(name, message, stack, code) {
  const error = new Error(message);
  error.name = name;
  error.stack = stack;
  if (code !== undefined) error.code = code;
  return error;
}

test("263 unit (AC7/AC3): error records carry a safe name, code, sanitized stack and the logging callsite, and nothing else", async () => {
  const target = {};
  const diagnostics = createUploadDiagnostics({ storage: storageWith("upload"), now: steppingClock(1, 3), target, loadTslog: async () => tslog });
  await diagnostics.ready;
  const trace = diagnostics.flow("upload");
  trace("file.read.start", { bytes: 9 });
  const error = errorWithStack("NotReadableError", "Secret Pip in owner-records.csv could not be read", [
    "NotReadableError: Secret Pip in owner-records.csv could not be read",
    "    at File.text (http://127.0.0.1:4321/?sessionId=staff-old:12:7)",
    "    at async handleFile (http://127.0.0.1:4321/app.js?v=staff-old#x:415:17)",
    "    at http://127.0.0.1:4321/app.js:40:3",
    "    at Rowan Example (data:text/plain,name%2Cspecies:1:1)",
    "handleFile@http://127.0.0.1:4321/app.js:415:17",
  ].join("\n"), 8);
  (function handleFileCaller() { trace("file.read.error", { error }); })();
  const record = target.__vetDiagnostics.events.at(-1);
  assert.equal(record.status, "fail");
  assert.equal(record.durationMs, 2);
  assert.equal(record.errorName, "NotReadableError");
  assert.equal(record.errorCode, 8);
  assert.deepEqual(record.errorStack, ["File.text@(page):12:7", "handleFile@app.js:415:17", "(anonymous)@app.js:40:3", "(anonymous)@(other):1:1", "handleFile@app.js:415:17"],
    "frames keep function, file and line; origins, queries, fragments, page paths and data URLs are dropped");
  assert.match(record.callsite, /^handleFileCaller@test\/upload-diagnostics-unit\.test\.js:\d+:\d+$/, "the callsite is the code that logged the error, not diagnostics.js");
  const stored = JSON.stringify(record);
  for (const value of [...SENSITIVE, "could not be read", "127.0.0.1", "/Users/", "4321"]) assert.ok(!stored.includes(value), `${value} is not recorded`);

  trace("upload.request.start");
  trace("upload.request.error", { error: errorWithStack("TypeError", "Failed to fetch staff-old", undefined, "ERR staff-old") });
  const failed = target.__vetDiagnostics.events.at(-1);
  assert.deepEqual([failed.phase, failed.span, failed.status, failed.errorName, failed.errorCode, failed.errorStack], ["upload.request.error", "upload.request", "fail", "TypeError", undefined, []],
    "a free-text code and a missing stack are dropped");
  assert.deepEqual(sanitizeFields({ error: { name: "Rowan Example", code: "ERR_STREAM_PREMATURE_CLOSE", stack: 42 } }), { errorName: "other", errorCode: "ERR_STREAM_PREMATURE_CLOSE", errorStack: [] });
});

// #263 AC8: session acquisition before the upload request (Codex review: a stalled /api/session was invisible).
test("263 unit (AC8): session acquisition is its own span at public/app.js#ensureSession, pending while it waits and fail with safe error fields", async () => {
  const target = {};
  let clock = 50;
  const diagnostics = createUploadDiagnostics({ storage: storageWith("upload"), now: () => clock, target, loadTslog: async () => tslog });
  await diagnostics.ready;
  const trace = diagnostics.flow("upload");
  trace("file.read.start", { bytes: 3 });
  trace("file.read.finish", { bytes: 3 });
  trace("session.acquire.start", { joined: true, sessionId: "staff-old", url: "/api/session" });
  clock = 4950;
  const [start] = target.__vetDiagnostics.events.filter((e) => e.phase === "session.acquire.start");
  assert.deepEqual([start.span, start.status, start.source, start.joined], ["session.acquire", "start", "public/app.js#ensureSession", true]);
  assert.deepEqual(target.__vetDiagnostics.snapshot().pending, [{ flow: "upload", run: 1, span: "session.acquire", phase: "session.acquire.pending", status: "pending",
    source: "public/app.js#ensureSession", startedAtMs: 50, elapsedMs: 4900 }], "a stuck shared renewal is an explicit pending marker");

  const second = diagnostics.flow("upload");
  clock = 5000;
  second("session.acquire.start", { joined: false });
  clock = 5012;
  second("session.acquire.finish", { changed: true, sessionId: "staff-new" });
  const finish = target.__vetDiagnostics.events.at(-1);
  assert.deepEqual([finish.status, finish.durationMs, finish.changed], ["success", 12, true]);

  const third = diagnostics.flow("upload");
  third("session.acquire.start", { joined: false });
  const timeout = new DOMException("signal timed out for staff-old", "TimeoutError");
  (function readStreamCaller() { third("session.acquire.error", { error: timeout }); })();
  const failed = target.__vetDiagnostics.events.at(-1);
  assert.deepEqual([failed.phase, failed.status, failed.errorName, failed.source], ["session.acquire.error", "fail", "TimeoutError", "public/app.js#ensureSession"]);
  assert.match(failed.callsite, /^readStreamCaller@test\/upload-diagnostics-unit\.test\.js:\d+:\d+$/);
  const stored = JSON.stringify(target.__vetDiagnostics.snapshot());
  for (const value of ["staff-old", "staff-new", "/api/session", "timed out"]) assert.ok(!stored.includes(value), `${value} is not recorded`);
  assert.deepEqual(sanitizeFields({ joined: "yes", changed: 1 }), {}, "joined and changed are booleans only");
});
