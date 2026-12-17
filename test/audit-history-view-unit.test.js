import test from "node:test";
import assert from "node:assert/strict";
import { actorLabel, historyQuery, historyRows } from "../public/history.js";
const escapeHtml = (s) => String(s ?? "").replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

test("history query converts local dates to UTC, encodes filters and uses opaque 100-row cursors only for history", () => {
  const filters = { from: "2026-12-01T10:00", to: "2026-12-02T12:00", recordId: "p-1", actorId: "admin-1", action: "patient.update", outcome: "success" };
  const q = new URLSearchParams(historyQuery(filters, { cursor: "opaque==" }));
  assert.equal(q.get("from"), new Date(filters.from).toISOString());
  assert.equal(q.get("to"), new Date(filters.to).toISOString());
  assert.equal(q.get("limit"), "100");
  assert.equal(q.get("cursor"), "opaque==");
  for (const key of ["recordId", "actorId", "action", "outcome"]) assert.equal(q.get(key), filters[key]);
  const exp = new URLSearchParams(historyQuery(filters, { format: "csv", cursor: "ignored" }));
  assert.equal(exp.get("format"), "csv");
  assert.equal(exp.has("cursor"), false);
  assert.equal(exp.has("limit"), false);
  assert.throws(() => historyQuery({ from: "bad date" }), /date/i);
  assert.throws(() => historyQuery({ from: "2026-12-03", to: "2026-12-01" }), /from/i);
});

test("history rows escape all columns and projected details including agent attribution", () => {
  const html = historyRows([{ timestamp: "<img>", executor: { type: "agent", id: '<script>alert(1)</script>' }, action: "<action>", target: { type: "patient", id: "<record>" }, outcome: "<outcome>", reviewer: { id: "<reviewer>" } }], escapeHtml);
  assert.ok(!html.includes('<script>'));
  assert.match(html, /&lt;script&gt;/);
  for (const token of ['img', 'action', 'record', 'outcome', 'reviewer']) assert.ok(html.includes(`&lt;${token}&gt;`));
  assert.match(html, /agent/);
});

test("actor column names the requesting and approving staff for agent changes", () => {
  assert.equal(
    actorLabel({ executor: { type: "system", id: "agent-executor" }, initiator: { type: "staff", id: "csr-1" }, reviewer: { type: "staff", id: "dvm-2" } }),
    "system / agent-executor · requested by staff / csr-1 · approved by staff / dvm-2",
  );
  assert.equal(
    actorLabel({ executor: { type: "staff", id: "admin-1" }, initiator: { attribution: "not_recorded" }, reviewer: { attribution: "not_recorded" } }),
    "staff / admin-1",
  );
});
