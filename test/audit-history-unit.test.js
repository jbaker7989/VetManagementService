// #19 unit tests: filter/cursor/CSV/permission/scan/projection rules of lib/auditHistory.js in isolation.
// Synthetic fixtures only. Real-boundary coverage lives in audit-history-integration and -e2e.
import test from "node:test";
import assert from "node:assert/strict";
import {
  LIMITS, auditPermission, csvCell, decodeCursor, encodeCursor, filterFingerprint, matchesFilters,
  parseExportQuery, parseHistoryQuery, projectEvent, registerAuditHistoryRoutes, scanHistory, toCsv,
} from "../lib/auditHistory.js";
import { readMachineClients } from "../lib/requestGuard.js";

const staff = (role, clinicId = "north") => ({ type: "staff", id: `${role}-1`, clinicId, role });
const client = (...permissions) => ({ id: "client", permissions: new Set(permissions) });
const integration = (c, clinicId = "north") => ({ type: "integration", id: c.id, clinicId, role: "integration", scopes: [...c.permissions] });
const event = (sequence, fields = {}) => ({
  schemaVersion: 1, eventId: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`, sequence,
  timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, sequence)).toISOString(), clinicId: "north",
  actor: { type: "staff", id: "admin-1", clinicId: "north", role: "admin" }, action: "patient_list_read", outcome: "success",
  requestId: `req-${sequence}`, causationId: `req-${sequence}`, metadata: {}, ...fields,
});
const fakeLog = (events) => {
  const calls = [];
  return {
    calls,
    async listAuditEvents({ afterSequence = 0, limit = 1000, action } = {}) {
      calls.push({ afterSequence, limit, action });
      return events.filter((e) => e.sequence > afterSequence && (!action || e.action === action)).slice(0, limit);
    },
  };
};

test("AUD-019 unit: history filters are strictly validated and tenant selectors or repeated parameters are refused", () => {
  const parsed = parseHistoryQuery({
    from: "2026-01-01T00:00:00Z", to: "2026-01-02T00:00:00.000Z", action: "patient.update", recordId: "p-0001",
    actorId: "admin-1", outcome: "success", limit: "25",
  });
  assert.deepEqual(parsed.filters, {
    from: "2026-01-01T00:00:00.000Z", to: "2026-01-02T00:00:00.000Z", action: "patient.update", recordId: "p-0001", actorId: "admin-1", outcome: "success",
  });
  assert.equal(parsed.limit, 25);
  assert.equal(parsed.cursor, null);
  assert.equal(parseHistoryQuery({}).limit, LIMITS.defaultPage);
  for (const query of [
    { clinicId: "south" }, { tenant: "south" }, { actor: "admin-1" }, { limit: "0" }, { limit: "101" }, { limit: "1.5" },
    { limit: "1e2" }, { from: "yesterday" }, { from: "2026-02-30T00:00:00Z" }, { from: "2026-01-02T00:00:00Z", to: "2026-01-01T00:00:00Z" },
    { outcome: "ok" }, { action: "DROP TABLE" }, { recordId: "=cmd|' /C calc'!A0" }, { actorId: ["a", "b"] }, { action: "" },
    { cursor: "x".repeat(LIMITS.maxCursorChars + 1) }, JSON.parse('{"__proto__":"x"}'),
  ]) {
    assert.throws(() => parseHistoryQuery(query), (error) => error.status === 400 && error.expose === true &&
      !String(error.message).includes("south") && !String(error.message).includes("calc"), JSON.stringify(query));
  }
  const exported = parseExportQuery({ format: "csv", afterSequence: "10", throughSequence: "20", action: "patient.update" });
  assert.deepEqual(exported, { filters: { action: "patient.update" }, format: "csv", afterSequence: 10, throughSequence: 20 });
  assert.deepEqual(parseExportQuery({}), { filters: {}, format: "json", afterSequence: 0, throughSequence: null });
  for (const query of [{ format: "xlsx" }, { cursor: "abc" }, { limit: "5" }, { afterSequence: "-1" }, { afterSequence: "5", throughSequence: "4" }, { clinicId: "north" }]) {
    assert.throws(() => parseExportQuery(query), (error) => error.status === 400, JSON.stringify(query));
  }
});

test("AUD-019 unit: cursors bind position, upper watermark, filter fingerprint and clinic and never grant authority", () => {
  const filters = { action: "patient.update" };
  const fp = filterFingerprint("north", filters);
  assert.equal(fp, filterFingerprint("north", { action: "patient.update" }), "fingerprint is deterministic");
  assert.notEqual(fp, filterFingerprint("south", filters), "fingerprint is bound to the clinic");
  assert.notEqual(fp, filterFingerprint("north", { action: "patient.create" }), "fingerprint is bound to filters");
  const cursor = encodeCursor({ position: 7, watermark: 12, fingerprint: fp, clinicId: "north" });
  assert.match(cursor, /^[A-Za-z0-9_-]+$/);
  assert.ok(cursor.length <= LIMITS.maxCursorChars);
  assert.deepEqual(decodeCursor(cursor, { clinicId: "north", fingerprint: fp, lastSequence: 40 }), { position: 7, watermark: 12 });

  const reject = (raw, context, label) => assert.throws(() => decodeCursor(raw, { clinicId: "north", fingerprint: fp, lastSequence: 40, ...context }),
    (error) => error.status === 400 && error.expose === true && !/north|south|sqlite|stack/i.test(error.message), label);
  reject(cursor, { clinicId: "south" }, "another clinic cannot reuse the cursor");
  reject(cursor, { fingerprint: filterFingerprint("north", { action: "patient.create" }) }, "changed filters invalidate the cursor");
  reject(cursor, { lastSequence: 11 }, "a watermark beyond the stored history is refused");
  reject("not-a-cursor", {}, "garbage");
  reject(Buffer.from(JSON.stringify({ v: 1, p: 13, w: 12, f: fp, c: "north" })).toString("base64url"), {}, "position past watermark");
  reject(Buffer.from(JSON.stringify({ v: 2, p: 1, w: 12, f: fp, c: "north" })).toString("base64url"), {}, "unknown version");
  reject(Buffer.from(JSON.stringify({ v: 1, p: 1, w: 12, f: fp, c: "north", role: "admin", permissions: ["audit-read"] })).toString("base64url"), {}, "extra authority fields");
  reject(Buffer.from(JSON.stringify({ v: 1, p: -1, w: 12, f: fp, c: "north" })).toString("base64url"), {}, "negative position");
  // A cursor is data, not permission: permission decisions never read it.
  assert.equal(auditPermission({ actor: staff("veterinarian"), cursor }, "read"), false);
});

test("AUD-019 unit: only staff admins or machines with the explicit audit scope may read or export tenant history", () => {
  assert.equal(auditPermission({ actor: staff("admin") }, "read"), true);
  assert.equal(auditPermission({ actor: staff("admin") }, "export"), true);
  for (const role of ["veterinarian", "staff"]) {
    assert.equal(auditPermission({ actor: staff(role) }, "read"), false, `${role} denied by default`);
    assert.equal(auditPermission({ actor: staff(role) }, "export"), false);
  }
  assert.equal(auditPermission({ actor: staff("admin", null) }, "read"), false, "no tenant, no tenant history");
  assert.equal(auditPermission({ actor: staff("admin"), machineClient: client("audit-read") }, "read"), false, "a staff session plus a bearer credential is an ambiguous principal");
  assert.equal(auditPermission({ actor: { type: "anonymous", id: null, clinicId: null, role: null } }, "read"), false, "local anonymous mode gains nothing");
  assert.equal(auditPermission({ actor: { type: "anonymous", id: null, clinicId: "north", role: null } }, "read"), false);
  const reader = client("read", "contact", "chat", "upload", "approval", "assignment");
  assert.equal(auditPermission({ actor: integration(reader), machineClient: reader }, "read"), false, "ordinary read never implies audit read");
  const auditor = client("audit-read");
  assert.equal(auditPermission({ actor: integration(auditor), machineClient: auditor }, "read"), true);
  assert.equal(auditPermission({ actor: integration(auditor), machineClient: auditor }, "export"), false, "audit-read does not grant export");
  const exporter = client("audit-export");
  assert.equal(auditPermission({ actor: integration(exporter), machineClient: exporter }, "export"), true);
  assert.equal(auditPermission({ actor: integration(exporter), machineClient: exporter }, "read"), false);
  assert.equal(auditPermission({ actor: integration(auditor, null), machineClient: auditor }, "read"), false, "unbound machine has no tenant");
  assert.equal(auditPermission({ actor: { ...integration(auditor), role: "admin" }, machineClient: client("read") }, "read"), false, "actor claims never replace registered scopes");
  // The registered scope vocabulary accepts the new scopes only by explicit registration.
  const [registered] = readMachineClients(JSON.stringify([{ id: "auditor", sha256: "a".repeat(64), permissions: ["audit-read", "audit-export"] }]));
  assert.deepEqual([...registered.permissions].sort(), ["audit-export", "audit-read"]);
  assert.throws(() => readMachineClients(JSON.stringify([{ id: "x", sha256: "b".repeat(64), permissions: ["audit-admin"] }])));
});

test("AUD-019 unit: CSV cells are always quoted and spreadsheet formulas are neutralized", () => {
  assert.equal(csvCell("plain"), '"plain"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell(null), '""');
  assert.equal(csvCell(42), '"42"');
  for (const dangerous of ["=1+1", "+cmd", "-2+3", "@SUM(A1)", "\t=x", "\r=x", " =x", "\n@x", "＝1+1"]) {
    const cell = csvCell(dangerous);
    assert.ok(cell.startsWith(`"'`), `${JSON.stringify(dangerous)} is prefixed so it is never evaluated: ${cell}`);
  }
  const line = toCsv([projectEvent(event(1, { target: { type: "patient", id: "p-0001" }, metadata: { fields: ["owner.phone"] } }), "north")]).split("\r\n");
  assert.match(line[0], /^"sequence","eventId","timestamp","action","outcome"/);
  assert.equal(line.length, 3, "header, one row and a trailing CRLF");
  assert.equal(line[2], "");
  assert.ok(line[1].split('","').length === line[0].split('","').length, "row and header have the same column count");
  assert.doesNotMatch(toCsv([]), /\n[^"\r]/, "no unquoted cells");
});

test("AUD-019 unit: bounded scans stop at the upper watermark and return progress even when nothing matches", async () => {
  const events = Array.from({ length: 30 }, (_, i) => event(i + 1, { action: i % 3 === 0 ? "patient.update" : "patient_list_read" }));
  const log = fakeLog(events);
  const none = await scanHistory({ listAuditEvents: log.listAuditEvents, afterSequence: 0, watermark: 25, filters: { actorId: "nobody" }, clinicId: "north", maxMatches: 10, maxScan: 8, chunk: 3 });
  assert.deepEqual(none.events, []);
  assert.equal(none.scanned, 8, "scan budget is honored exactly");
  assert.equal(none.position, 8, "progress cursor advances through scanned events");
  assert.equal(none.complete, false);
  assert.ok(log.calls.every((c) => c.limit <= 3), "chunks are bounded");
  const rest = await scanHistory({ listAuditEvents: log.listAuditEvents, afterSequence: 8, watermark: 25, filters: {}, clinicId: "north", maxMatches: 100, maxScan: 100, chunk: 7 });
  assert.equal(rest.events.at(-1).sequence, 25, "events after the upper watermark (later self-audit) are never included");
  assert.equal(rest.position, 25);
  assert.equal(rest.complete, true);
  const page = await scanHistory({ listAuditEvents: log.listAuditEvents, afterSequence: 0, watermark: 25, filters: {}, clinicId: "north", maxMatches: 4, maxScan: 100, chunk: 10 });
  assert.deepEqual(page.events.map((e) => e.sequence), [1, 2, 3, 4]);
  assert.equal(page.position, 4, "next page resumes after the last returned event");
  assert.equal(page.complete, false);
  // Regression: a short datastore read that stops early at the page limit is not the end of history.
  const short = await scanHistory({ listAuditEvents: fakeLog(events.slice(0, 5)).listAuditEvents, afterSequence: 0, watermark: 5, filters: {}, clinicId: "north", maxMatches: 2 });
  assert.deepEqual({ position: short.position, complete: short.complete }, { position: 2, complete: false });
  const pushed = fakeLog(events);
  const actions = await scanHistory({ listAuditEvents: pushed.listAuditEvents, afterSequence: 0, watermark: 25, filters: { action: "patient.update" }, clinicId: "north", maxMatches: 100, maxScan: 100, chunk: 1000 });
  assert.deepEqual(actions.events.map((e) => e.sequence), [1, 4, 7, 10, 13, 16, 19, 22, 25]);
  assert.ok(pushed.calls.every((c) => c.action === "patient.update"), "action filter is pushed down to the datastore");
  assert.equal(actions.complete, true);
  const empty = await scanHistory({ listAuditEvents: fakeLog([]).listAuditEvents, afterSequence: 0, watermark: 0, filters: {}, clinicId: "north", maxMatches: 10 });
  assert.deepEqual({ events: empty.events, complete: empty.complete, position: empty.position }, { events: [], complete: true, position: 0 });
  // Equal timestamps keep deterministic sequence order; foreign-clinic rows are skipped but still counted as scanned.
  const tied = [event(1, { timestamp: "2026-01-01T00:00:00.000Z" }), event(2, { timestamp: "2026-01-01T00:00:00.000Z", clinicId: "south", actor: staff("admin", "south") }), event(3, { timestamp: "2026-01-01T00:00:00.000Z" })];
  const tiedScan = await scanHistory({ listAuditEvents: fakeLog(tied).listAuditEvents, afterSequence: 0, watermark: 3, filters: {}, clinicId: "north", maxMatches: 10 });
  assert.deepEqual(tiedScan.events.map((e) => e.sequence), [1, 3]);
  assert.equal(tiedScan.scanned, 3);
});

test("AUD-019 unit: filters match time, action, record, any principal and outcome inside the bound clinic only", () => {
  const linked = event(5, {
    action: "patient.update", target: { type: "patient", id: "p-0002" }, scope: { recordIds: ["p-0002", "p-0003"], count: 2, truncated: false },
    actor: { type: "system", id: "agent", clinicId: "north", role: "service" },
    initiator: { type: "staff", id: "vet-1", clinicId: "north", role: "veterinarian" },
    reviewer: { type: "staff", id: "admin-1", clinicId: "north", role: "admin" }, outcome: "success",
  });
  assert.ok(matchesFilters(linked, {}, "north"));
  assert.ok(!matchesFilters(linked, {}, "south"), "foreign clinic never matches");
  assert.ok(matchesFilters(linked, { recordId: "p-0003" }, "north"), "scope ids match record filter");
  assert.ok(!matchesFilters(linked, { recordId: "p-0009" }, "north"));
  for (const actorId of ["agent", "vet-1", "admin-1"]) assert.ok(matchesFilters(linked, { actorId }, "north"), actorId);
  assert.ok(matchesFilters(linked, { from: "2026-01-01T00:00:05.000Z", to: "2026-01-01T00:00:05.000Z" }, "north"), "bounds are inclusive");
  assert.ok(!matchesFilters(linked, { from: "2026-01-01T00:00:06.000Z" }, "north"));
  assert.ok(!matchesFilters(linked, { outcome: "denied" }, "north"));
  assert.ok(matchesFilters(event(6, { clinicId: null, actor: { type: "unknown", id: null, clinicId: null, role: null } }), {}, "north"), "unbound legacy rows on this bound volume are shown (and marked)");
});

test("AUD-019 unit: projection shows initiator, executor and reviewer, unknown and legacy provenance, and no protected revision", () => {
  const linked = projectEvent(event(5, {
    action: "patient.update", protectedRevisionRef: "a1b2c3d4", runId: "run-1",
    actor: { type: "system", id: "agent", clinicId: "north", role: "service" },
    initiator: { type: "staff", id: "vet-1", clinicId: "north", role: "veterinarian" },
    reviewer: { type: "staff", id: "admin-1", clinicId: "north", role: "admin" },
    metadata: { fields: ["owner.phone"], fieldCount: 1, source: "chat" },
  }), "north");
  assert.deepEqual(linked.executor, { attribution: "recorded", type: "system", id: "agent", role: "service" });
  assert.deepEqual(linked.initiator, { attribution: "recorded", type: "staff", id: "vet-1", role: "veterinarian" });
  assert.deepEqual(linked.reviewer, { attribution: "recorded", type: "staff", id: "admin-1", role: "admin" });
  assert.equal(linked.provenance, "versioned");
  assert.equal(linked.clinicProvenance, "bound");
  assert.equal(linked.runId, "run-1");
  assert.ok(!("protectedRevisionRef" in linked), "protected revision references are never exposed");
  assert.ok(!JSON.stringify(linked).includes("a1b2c3d4"));
  assert.deepEqual(linked.metadata, { fields: ["owner.phone"], fieldCount: 1, source: "chat" });

  const unknown = projectEvent(event(6, { actor: { type: "unknown", id: null, clinicId: null, role: null }, clinicId: null }), "north");
  assert.deepEqual(unknown.executor, { attribution: "unknown", type: "unknown", id: null, role: null });
  assert.deepEqual(unknown.initiator, { attribution: "not_recorded" });
  assert.deepEqual(unknown.reviewer, { attribution: "not_recorded" });
  assert.equal(unknown.clinicProvenance, "unbound_legacy");

  const legacy = projectEvent({ sequence: 7, eventId: "legacy-7", action: "legacy_import", actor: "Dr Synthetic", note: "Synthetic note body", metadata: { phone: "555-0100" }, before: { owner: { phone: "555-0100" } } }, "north");
  assert.equal(legacy.provenance, "legacy");
  assert.equal(legacy.schemaVersion, null);
  assert.deepEqual(legacy.executor, { attribution: "unknown", type: "unknown", id: null, role: null });
  assert.equal(legacy.metadataOmitted, true);
  for (const leaked of ["Dr Synthetic", "Synthetic note body", "555-0100"]) assert.ok(!JSON.stringify(legacy).includes(leaked), leaked);
});

test("AUD-019 unit: handlers commit read/export evidence before any byte and fail closed with a generic 503", async () => {
  const events = Array.from({ length: 3 }, (_, i) => event(i + 1));
  const harness = ({ recordResult = (input) => ({ eventId: "self", ...input }), list = async () => events } = {}) => {
    const routes = new Map();
    const log = [];
    const dataStore = { getAuditHealth: async () => ({ status: "ok", lastSequence: 3 }), listAuditEvents: list };
    registerAuditHistoryRoutes({
      get: (route, permissions, handler) => routes.set(route, { permissions, handler }),
      dataStore,
      record: async (input) => { log.push(["record", input.action, input.outcome]); return recordResult(input); },
      recordDenial: async (input) => { log.push(["deny", input.action]); return input; },
      eventFor: (_res, fields) => ({ actor: staff("admin"), ...fields }),
      rejectRequest: async (res, status, body) => { log.push(["reject", status]); return res.status(status).json(body); },
      unavailable: (res) => res.status(503).json({ error: "Service temporarily unavailable" }),
    });
    const invoke = async (route, query = {}) => {
      const res = {
        locals: { actor: staff("admin") }, headers: {}, statusCode: 200, body: undefined,
        set(name, value) { Object.assign(this.headers, typeof name === "object" ? name : { [name]: value }); return this; },
        status(code) { this.statusCode = code; return this; },
        json(body) { log.push(["send", this.statusCode]); this.body = JSON.stringify(body); return this; },
        send(body) { log.push(["send", this.statusCode]); this.body = body; return this; },
      };
      await routes.get(route).handler({ query }, res);
      return res;
    };
    return { routes, log, invoke };
  };
  const ok = harness();
  assert.deepEqual(ok.routes.get("/audit/history").permissions, ["audit-read"]);
  assert.deepEqual(ok.routes.get("/audit/export").permissions, ["audit-export"]);
  const page = await ok.invoke("/audit/history");
  assert.equal(page.statusCode, 200);
  assert.deepEqual(ok.log, [["record", "audit_history_read", "success"], ["send", 200]], "evidence commits before bytes");
  const exported = await ok.invoke("/audit/export", { format: "csv" });
  assert.equal(exported.statusCode, 200);
  assert.deepEqual(ok.log.slice(-2), [["record", "audit_history_export", "success"], ["send", 200]]);

  const noEvidence = harness({ recordResult: () => null });
  for (const route of ["/audit/history", "/audit/export"]) {
    const refused = await noEvidence.invoke(route);
    assert.equal(refused.statusCode, 503, route);
    assert.equal(refused.body, JSON.stringify({ error: "Service temporarily unavailable" }));
  }
  const broken = harness({ list: async () => { throw new Error("SQLITE_BUSY at /var/clinic/vetscribe.sqlite owner@example.test"); } });
  const failed = await broken.invoke("/audit/history");
  assert.equal(failed.statusCode, 503);
  assert.doesNotMatch(failed.body, /SQLITE|vetscribe|example/);
  assert.deepEqual(broken.log, [["record", "audit_history_read", "failure"], ["send", 503]], "the storage failure is itself recorded");
});
