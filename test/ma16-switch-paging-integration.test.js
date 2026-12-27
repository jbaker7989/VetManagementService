// #261 integration on the real SQLite and PostgreSQL 16 authorities: a switch reaches every open job of its agent even
// when they span more than one listState page (pages capped by the seam at 2 rows, as the adapters cap them at 10,000),
// leaves other agents' rows alone, and stays one atomic change with its audit count.
import test from "node:test";
import assert from "node:assert/strict";
import { ADAPTERS, twoProcesses } from "./helpers/durableAdapters.js";
import { clampStatePages } from "./helpers/statePageClamp.js";

const DESK = { type: "staff", id: "desk-1", clinicId: null, role: "staff" };
const ADMIN = { type: "staff", id: "admin-1", clinicId: null, role: "admin" };
const VISITS = 5;

async function queued(first) {
  const patient = await first.upsertPatient({ name: "Rex", species: "dog", owner: { name: "Sam Lee", phone: "555-0100" } }, { source: "ui", actor: DESK });
  for (const id of ["visit-summary", "bill-draft"]) await first.setAgentState(id, "on", { actor: ADMIN, reason: "testing" });
  const ids = [];
  for (let i = 0; i < VISITS; i++) {
    const visit = await first.upsertVisit({ patientId: patient.id, status: "in-treatment", reasonForVisit: "limping", treatmentLog: [{ performedBy: "x", note: "Exam" }] }, { source: "ui", actor: DESK });
    await first.upsertVisit({ id: visit.id, status: "closed" }, { source: "ui", actor: DESK });
    ids.push(visit.id);
  }
  return ids;
}
const jobs = (store) => store.authority.read(async (t) => (await t.listState("agent_jobs", { now: null })).map((row) => ({ owner: row.owner, ...row.data })));
const of = (rows, agentId) => rows.filter((row) => row.agentId === agentId).map((row) => row.status).sort();

for (const [name, factory, skip] of ADAPTERS) {
  test(`#261 integration (${name}): pause, resume and off reach every job across pages; other agents are untouched`, { skip }, async (t) => {
    const { first } = await twoProcesses(t, factory);
    await queued(first);
    clampStatePages(first.authority, 2, { methods: ["write"] }); // the switch transaction; the test reads every row normally
    const many = Array(VISITS);
    assert.equal((await first.setAgentState("visit-summary", "paused", { actor: ADMIN, reason: "incident" })).count, VISITS);
    let rows = await jobs(first);
    assert.deepEqual(of(rows, "visit-summary"), many.fill("held"));
    assert.deepEqual(of(rows, "bill-draft"), Array(VISITS).fill("queued"), "another agent's interleaved rows are untouched");
    assert.equal((await first.setAgentState("visit-summary", "on", { actor: ADMIN, reason: "other" })).count, VISITS);
    assert.deepEqual(of(await jobs(first), "visit-summary"), Array(VISITS).fill("queued"));
    assert.equal((await first.setAgentState("visit-summary", "off", { actor: ADMIN, reason: "incident" })).count, VISITS);
    rows = await jobs(first);
    assert.deepEqual(of(rows, "visit-summary"), Array(VISITS).fill("skipped"));
    assert.ok(rows.filter((row) => row.agentId === "visit-summary").every((row) => row.owner !== "open"), "no visit-summary row is left runnable");
    const counts = (await first.listAuditEvents({ action: "agent.switch" })).slice(-3).map((e) => [e.metadata.agentState, e.metadata.count]);
    assert.deepEqual(counts, [["paused", VISITS], ["on", VISITS], ["off", VISITS]], "the audit count is every row moved");
  });

  test(`#261 integration (${name}): a failure on a later page rolls back the whole switch, its audit event and every earlier page`, { skip }, async (t) => {
    const { first, second } = await twoProcesses(t, factory);
    await queued(first);
    clampStatePages(second.authority, 2, { failOnPage: 2, methods: ["write"] });
    const before = await first.listAuditEvents({ action: "agent.switch" });
    await assert.rejects(second.setAgentState("visit-summary", "off", { actor: ADMIN, reason: "incident" }), /injected page failure/);
    assert.equal(await first.getAgentState("visit-summary"), "on");
    assert.deepEqual(of(await jobs(first), "visit-summary"), Array(VISITS).fill("queued"), "the first page's changes were rolled back");
    assert.equal((await first.listAuditEvents({ action: "agent.switch" })).length, before.length);
  });
}
