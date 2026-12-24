// #37 unit tests: newest-first (order=desc) query parsing, direction-bound cursors, descending bounded
// scans and the History request gate, in isolation. Synthetic fixtures only.
import test from "node:test";
import assert from "node:assert/strict";
import {
  LIMITS, decodeCursor, encodeCursor, filterFingerprint, parseExportQuery, parseHistoryQuery, scanHistory,
} from "../lib/auditHistory.js";
import { createRequestGate, historyQuery } from "../public/history.js";

const SAME_TIME = "2026-01-01T00:00:00.000Z";
const event = (sequence, fields = {}) => ({
  schemaVersion: 1, eventId: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`, sequence,
  timestamp: SAME_TIME, clinicId: "north", actor: { type: "staff", id: "admin-1", clinicId: "north", role: "admin" },
  action: "patient_list_read", outcome: "success", requestId: `req-${sequence}`, metadata: {}, ...fields,
});
// Models the datastore contract: ascending after an exclusive lower bound, or descending at or below an
// inclusive upper bound. Every call is recorded so the tests can prove bounded reads.
const fakeLog = (events) => {
  const calls = [];
  return {
    calls,
    async listAuditEvents({ afterSequence = 0, throughSequence, order = "asc", limit = 1000, action } = {}) {
      calls.push({ afterSequence, throughSequence, order, limit, action });
      const visible = events.filter((e) => (!action || e.action === action));
      if (order === "desc") return visible.filter((e) => e.sequence > afterSequence && e.sequence <= throughSequence).reverse().slice(0, limit);
      return visible.filter((e) => e.sequence > afterSequence).slice(0, limit);
    },
  };
};
const refusal = (error) => error.status === 400 && error.expose === true && !/north|south|sqlite|stack|desc|asc|"o"/i.test(error.message);

test("NH-037 unit: order is asc by default, accepts only asc/desc, and export does not accept an order", () => {
  assert.equal(parseHistoryQuery({}).order, "asc", "existing API callers keep ascending order");
  assert.equal(parseHistoryQuery({ order: "asc" }).order, "asc");
  assert.equal(parseHistoryQuery({ order: "desc", limit: "3" }).order, "desc");
  for (const order of ["DESC", "descending", "newest", "1", " desc", "desc ", "asc,desc"]) {
    assert.throws(() => parseHistoryQuery({ order }), (error) => error.status === 400 && /order must be asc or desc/.test(error.message), order);
  }
  assert.throws(() => parseHistoryQuery({ order: ["asc", "desc"] }), (error) => error.status === 400, "repeated order");
  assert.throws(() => parseHistoryQuery({ order: "" }), (error) => error.status === 400, "empty order");
  assert.throws(() => parseExportQuery({ order: "desc" }), (error) => error.status === 400, "export keeps sequence order and has no order parameter");
  assert.throws(() => parseExportQuery({ order: "asc" }), (error) => error.status === 400);
});

test("NH-037 unit: new cursors bind direction, clinic and filters; legacy v1 cursors resume ascending only", () => {
  const filters = { action: "patient.update" };
  const fpAsc = filterFingerprint("north", filters, "asc");
  const fpDesc = filterFingerprint("north", filters, "desc");
  assert.notEqual(fpAsc, fpDesc, "the canonical fingerprint includes the direction");
  assert.notEqual(fpDesc, filterFingerprint("south", filters, "desc"));
  assert.notEqual(fpDesc, filterFingerprint("north", {}, "desc"));
  assert.equal(filterFingerprint("north", filters), filterFingerprint("north", filters), "legacy fingerprint is unchanged and deterministic");

  const desc = encodeCursor({ position: 9, watermark: 12, fingerprint: fpDesc, clinicId: "north", order: "desc" });
  assert.match(desc, /^[A-Za-z0-9_-]+$/);
  assert.ok(desc.length <= LIMITS.maxCursorChars);
  const context = { clinicId: "north", fingerprint: fpDesc, legacyFingerprint: filterFingerprint("north", filters), order: "desc", lastSequence: 40 };
  assert.deepEqual(decodeCursor(desc, context), { position: 9, watermark: 12 });
  const reject = (raw, override, label) => assert.throws(() => decodeCursor(raw, { ...context, ...override }), refusal, label);
  reject(desc, { order: "asc", fingerprint: fpAsc }, "a descending cursor is refused for an ascending search");
  reject(desc, { clinicId: "south", fingerprint: filterFingerprint("south", filters, "desc") }, "another clinic cannot reuse it");
  reject(desc, { fingerprint: filterFingerprint("north", {}, "desc") }, "changed filters invalidate it");
  reject(desc, { lastSequence: 11 }, "watermark beyond stored history");

  const asc = encodeCursor({ position: 3, watermark: 12, fingerprint: fpAsc, clinicId: "north", order: "asc" });
  reject(asc, {}, "an ascending cursor is refused for a descending search");
  assert.deepEqual(decodeCursor(asc, { ...context, order: "asc", fingerprint: fpAsc }), { position: 3, watermark: 12 });

  // Legacy (#19, v1, no direction) cursors were always ascending: accepted ascending, never reinterpreted.
  const legacy = encodeCursor({ position: 5, watermark: 12, fingerprint: filterFingerprint("north", filters), clinicId: "north" });
  assert.equal(JSON.parse(Buffer.from(legacy, "base64url").toString()).v, 1, "no order given: the legacy shape is still produced");
  assert.deepEqual(decodeCursor(legacy, { ...context, order: "asc", fingerprint: fpAsc }), { position: 5, watermark: 12 });
  reject(legacy, {}, "a legacy cursor is never treated as descending");
  reject(legacy, { order: "asc", fingerprint: fpAsc, legacyFingerprint: filterFingerprint("north", {}) }, "legacy filters still bind");

  // Forged direction fields: unknown order values, v1 carrying an order, v2 without one, and a v2 cursor with
  // the legacy fingerprint all fail closed.
  const forge = (data) => Buffer.from(JSON.stringify(data)).toString("base64url");
  reject(forge({ v: 2, o: "sideways", p: 1, w: 12, f: fpDesc, c: "north" }), {}, "unknown direction");
  reject(forge({ v: 1, o: "desc", p: 1, w: 12, f: fpDesc, c: "north" }), {}, "v1 never carries a direction");
  reject(forge({ v: 2, p: 1, w: 12, f: fpDesc, c: "north" }), {}, "v2 always carries a direction");
  reject(forge({ v: 2, o: "desc", p: 1, w: 12, f: filterFingerprint("north", filters), c: "north" }), {}, "v2 needs the direction-bound fingerprint");
  reject(forge({ v: 3, o: "desc", p: 1, w: 12, f: fpDesc, c: "north" }), {}, "unknown version");
  reject(forge({ v: 2, o: "desc", p: 1, w: 12, f: fpDesc, c: "north", role: "admin" }), {}, "extra authority fields");
});

test("NH-037 unit: descending cursor integer edges are safe and positions stay inside the frozen watermark", () => {
  const fp = filterFingerprint("north", {}, "desc");
  const forge = (p, w) => Buffer.from(JSON.stringify({ v: 2, o: "desc", p, w, f: fp, c: "north" })).toString("base64url");
  const ctx = (lastSequence) => ({ clinicId: "north", fingerprint: fp, order: "desc", lastSequence });
  assert.deepEqual(decodeCursor(forge(0, 0), ctx(0)), { position: 0, watermark: 0 }, "an empty history is a valid boundary");
  const max = Number.MAX_SAFE_INTEGER;
  assert.deepEqual(decodeCursor(forge(max - 1, max), ctx(max)), { position: max - 1, watermark: max }, "the largest safe sequence needs no watermark+1");
  for (const [p, w, last, label] of [
    [-1, 5, 5, "negative position"], [6, 5, 5, "position above the watermark"], [1.5, 5, 5, "fractional position"],
    [max + 1, max + 1, max + 1, "unsafe integers"], [1, max + 2, max, "unsafe watermark"], ["3", 5, 5, "string position"], [null, 5, 5, "null position"],
  ]) {
    assert.throws(() => decodeCursor(forge(p, w), ctx(last)), refusal, label);
  }
});

test("NH-037 unit: descending scans traverse strictly below the last position inside the watermark with no duplicates or omissions", async () => {
  // Equal timestamps everywhere and a sequence gap: only the audit sequence orders the events.
  const events = Array.from({ length: 25 }, (_, i) => event(i + 1)).filter((e) => e.sequence !== 13);
  const log = fakeLog(events);
  const seen = [];
  let position = 22; // frozen inclusive watermark; 23..25 were appended later (e.g. this read's own self-audit)
  const pages = [];
  for (let guard = 0; guard < 20; guard++) {
    const page = await scanHistory({ listAuditEvents: log.listAuditEvents, order: "desc", throughSequence: position, watermark: 22, filters: {}, clinicId: "north", maxMatches: 4, chunk: 3 });
    pages.push(page);
    seen.push(...page.events.map((e) => e.sequence));
    if (page.complete) break;
    assert.ok(page.position < position, "progress strictly decreases");
    position = page.position;
  }
  const expected = events.map((e) => e.sequence).filter((s) => s <= 22).reverse();
  assert.deepEqual(seen, expected, "newest first, every event exactly once, nothing above the watermark");
  assert.equal(new Set(seen).size, seen.length);
  assert.equal(pages.at(-1).position, 0, "a complete descending scan has examined everything down to the start");
  assert.ok(log.calls.every((c) => c.order === "desc" && c.limit <= 3 && Number.isSafeInteger(c.throughSequence) && c.throughSequence <= 22 && c.throughSequence >= 0),
    "every datastore read is bounded, descending and never asks above the watermark");
  assert.ok(log.calls.every((c) => c.throughSequence !== 23), "no watermark+1 arithmetic");
  assert.equal(pages[0].events[0].sequence, 22);
});

test("NH-037 unit: sparse descending filters report scan progress across chunks and the scan budget, without empty-page loops", async () => {
  const events = Array.from({ length: 40 }, (_, i) => event(i + 1, { outcome: [2, 30].includes(i + 1) ? "denied" : "success" }));
  const log = fakeLog(events);
  const first = await scanHistory({ listAuditEvents: log.listAuditEvents, order: "desc", throughSequence: 40, watermark: 40, filters: { outcome: "denied" }, clinicId: "north", maxMatches: 10, maxScan: 8, chunk: 3 });
  assert.deepEqual(first.events, [], "nothing matched in the budget");
  assert.equal(first.scanned, 8, "the scan budget is honored exactly across a partial chunk");
  assert.equal(first.position, 32, "progress is the next unexamined sequence (40..33 were examined)");
  assert.equal(first.complete, false, "an empty page with budget exhausted is not the end");
  const second = await scanHistory({ listAuditEvents: log.listAuditEvents, order: "desc", throughSequence: first.position, watermark: 40, filters: { outcome: "denied" }, clinicId: "north", maxMatches: 10, maxScan: 8, chunk: 3 });
  assert.deepEqual(second.events.map((e) => e.sequence), [30]);
  assert.equal(second.position, 24);
  let position = second.position;
  const later = [];
  for (let guard = 0; guard < 10 && position > 0; guard++) {
    const page = await scanHistory({ listAuditEvents: log.listAuditEvents, order: "desc", throughSequence: position, watermark: 40, filters: { outcome: "denied" }, clinicId: "north", maxMatches: 10, maxScan: 8, chunk: 3 });
    assert.ok(page.position < position, "every page makes progress");
    later.push(...page.events.map((e) => e.sequence));
    position = page.position;
  }
  assert.deepEqual(later, [2]);
  assert.equal(position, 0);

  // Action push-down: a short read is the end of matching history even far above sequence 1.
  const pushed = fakeLog(Array.from({ length: 30 }, (_, i) => event(i + 1, { action: i + 1 === 20 ? "patient.update" : "patient_list_read" })));
  const once = await scanHistory({ listAuditEvents: pushed.listAuditEvents, order: "desc", throughSequence: 30, watermark: 30, filters: { action: "patient.update" }, clinicId: "north", maxMatches: 5, chunk: 3 });
  assert.deepEqual(once.events.map((e) => e.sequence), [20]);
  assert.equal(once.complete, true);
  assert.equal(once.position, 0);
  assert.ok(pushed.calls.every((c) => c.action === "patient.update"));
});

test("NH-037 unit: descending scans handle empty history, exhaustion at the page limit, foreign clinics and invalid datastore order", async () => {
  const empty = await scanHistory({ listAuditEvents: fakeLog([]).listAuditEvents, order: "desc", throughSequence: 0, watermark: 0, filters: {}, clinicId: "north", maxMatches: 5 });
  assert.deepEqual(empty, { events: [], scanned: 0, position: 0, complete: true });
  const ended = await scanHistory({ listAuditEvents: fakeLog([event(1), event(2)]).listAuditEvents, order: "desc", throughSequence: 2, watermark: 2, filters: {}, clinicId: "north", maxMatches: 2 });
  assert.deepEqual(ended.events.map((e) => e.sequence), [2, 1]);
  assert.equal(ended.complete, true, "reaching sequence 1 ends a descending scan");
  assert.equal(ended.position, 0);
  const mixed = [event(1), event(2, { clinicId: "south" }), event(3, { clinicId: null }), event(4)];
  const tenant = await scanHistory({ listAuditEvents: fakeLog(mixed).listAuditEvents, order: "desc", throughSequence: 4, watermark: 4, filters: {}, clinicId: "north", maxMatches: 10 });
  assert.deepEqual(tenant.events.map((e) => e.sequence), [4, 3, 1], "another clinic's events never match; unbound legacy rules are unchanged");
  for (const rows of [[event(5), event(6)], [event(3), event(3)], [{ ...event(2), sequence: null }]]) {
    await assert.rejects(scanHistory({ listAuditEvents: async () => rows, order: "desc", throughSequence: 5, watermark: 5, filters: {}, clinicId: "north", maxMatches: 5 }),
      /order is invalid/, "rows above the bound, repeated or malformed sequences are an integrity error");
  }
});

test("NH-037 unit: History queries send an explicit order for searches only and the request gate ignores stale completions", () => {
  const q = new URLSearchParams(historyQuery({ action: "patient.update" }, { order: "desc", cursor: "abc" }));
  assert.equal(q.get("order"), "desc");
  assert.equal(q.get("cursor"), "abc");
  assert.equal(new URLSearchParams(historyQuery({}, { order: "asc" })).get("order"), "asc");
  assert.equal(new URLSearchParams(historyQuery({}, {})).has("order"), false, "callers that give no order keep the API default");
  const exported = new URLSearchParams(historyQuery({}, { order: "desc", format: "csv" }));
  assert.equal(exported.has("order"), false, "export keeps sequence order: no order is sent");
  assert.throws(() => historyQuery({}, { order: "newest" }), /order/i);

  const aborted = [];
  class FakeAbort { constructor() { this.signal = { aborted: false }; } abort() { this.signal.aborted = true; aborted.push(this); } }
  const gate = createRequestGate(FakeAbort);
  const a = gate.begin();
  assert.equal(a.isCurrent(), true);
  const b = gate.begin();
  assert.equal(a.isCurrent(), false, "a newer request makes the older one stale");
  assert.equal(a.signal.aborted, true, "and cancels its fetch");
  assert.equal(b.isCurrent(), true);
  gate.cancel();
  assert.equal(b.isCurrent(), false, "closing or resetting cancels the current request");
  assert.equal(b.signal.aborted, true);
  assert.equal(aborted.length, 2);
  const c = gate.begin();
  assert.equal(c.isCurrent(), true, "a new request after cancel is current");
});
