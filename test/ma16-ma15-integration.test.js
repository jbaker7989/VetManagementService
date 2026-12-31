// #58 MA-16 merged with #57 MA-15 (durable triggers, fail-closed attempt audits, Re-run ends backoff). Integration
// tests over the real SQLite and PostgreSQL 16 authorities (VET_PG_TEST_URL), two "processes" over one authority.
// Synthetic data, scripted models.
import test from "node:test";
import assert from "node:assert/strict";
import { jobKey } from "../lib/agents/events.js";
import { BACKOFF_MS } from "../lib/agents/jobs.js";
import { DISABLED_NOTE } from "../lib/agents/switches.js";
import { ADAPTERS, DESK } from "./helpers/durableAdapters.js";
import { ADMIN, clinicOver } from "./helpers/ma15.js";

const set = (f, state) => f.first.setAgentState("visit-summary", state, { actor: ADMIN, reason: "testing" });
const close = (f) => f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });

for (const [name, factory, skip] of ADAPTERS) {
  test(`integration (${name}): a paused agent's event is held under its #57 event key, and one row per (event, agent) survives the resume`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    await set(f, "paused");
    await close(f);
    const [change] = (await f.first.listAuditEvents({ action: "visit.update" })).filter((e) => e.target.id === f.visitId).slice(-1);
    const held = await f.row("visit-summary");
    assert.equal(held.id, jobKey(change.eventId, "visit.closed", "visit-summary"), "the row is keyed by the change's audit event");
    assert.deepEqual([held.owner, held.data.status, held.data.heldFrom, held.data.event], ["open", "held", "queued", "visit.closed"]);
    assert.equal(await f.a.jobs.runOnce(), false, "held work is never claimed");
    await set(f, "on");
    assert.equal(await f.drain(), 1);
    const rows = (await f.rows()).filter((r) => r.data.agentId === "visit-summary");
    assert.deepEqual(rows.map((r) => [r.id, r.data.status]), [[held.id, "drafted"]], "the held row is the one that ran");
    const [draft] = await f.drafts();
    assert.deepEqual([draft.event, draft.disabledAgent], ["visit.closed", undefined]);
    assert.deepEqual(await f.jobAudits(), [["success", "visit-summary", 1, null, "visit.closed"]]);
  });

  test(`integration (${name}): a failed attempt while paused is audited first, held with the attempt counted, and the resume keeps its backoff until a staff Re-run`, { skip, timeout: 60000 }, async (t) => {
    let fail = true;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let entered;
    const inside = new Promise((resolve) => { entered = resolve; });
    const f = await clinicOver(t, factory, { enable: ["visit-summary"], model: async (agentId) => {
      if (fail) { entered(); await gate; throw new Error("synthetic model failure"); }
      return JSON.stringify({ reason: "Rex was limping.", findings: "The vet found a sore leg.", treatment: "Rex had a full exam.", whenToCall: "Call us if Rex seems worse." });
    } });
    await close(f);
    const running = f.a.jobs.runOnce();
    await inside;
    await set(f, "paused"); // the attempt is in flight; a retry would be a new run
    release();
    await running;
    const held = (await f.row("visit-summary")).data;
    assert.deepEqual([held.status, held.heldFrom, held.attempts, held.owedAudit ?? null], ["held", "queued", 1, null], "the failed attempt stays counted");
    assert.deepEqual(await f.jobAudits(), [["failure", "visit-summary", 1, "agent_error", "visit.closed"]], "audited before the job moved");

    fail = false;
    await set(f, "on");
    const resumed = await f.row("visit-summary");
    assert.equal(resumed.data.status, "queued");
    assert.equal(resumed.data.nextAt, held.nextAt, "the resume keeps the retry backoff");
    assert.ok(resumed.data.nextAt - Date.parse(held.finishedAt) >= BACKOFF_MS[0] - 5_000, "about one minute after the failure");
    assert.equal(await f.a.jobs.runOnce(), false, "still waiting out its backoff after the resume");

    const rerun = await f.a.jobs.request({ agentId: "visit-summary", visitId: f.visitId, actor: DESK });
    assert.equal(rerun.id, resumed.id, "the Re-run names the waiting job");
    assert.equal(await f.drain(), 1);
    assert.deepEqual([(await f.row("visit-summary")).data.status, (await f.row("visit-summary")).data.attempts], ["drafted", 2]);
    assert.deepEqual((await f.jobAudits()).map((a) => a.slice(0, 3)), [["failure", "visit-summary", 1], ["success", "visit-summary", 2]]);
  });

  test(`integration (${name}): a run in flight when its agent is switched off drafts with both its #57 trigger and the #58 disabled mark`, { skip, timeout: 60000 }, async (t) => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let entered;
    const inside = new Promise((resolve) => { entered = resolve; });
    const f = await clinicOver(t, factory, { enable: ["visit-summary"], model: async () => {
      entered(); await gate;
      return JSON.stringify({ reason: "Rex was limping.", findings: "The vet found a sore leg.", treatment: "Rex had a full exam.", whenToCall: "Call us if Rex seems worse." });
    } });
    await close(f);
    const running = f.a.jobs.runOnce();
    await inside;
    await set(f, "off");
    release();
    await running;
    const row = await f.row("visit-summary");
    assert.equal(row.data.status, "drafted");
    const [draft] = await f.drafts();
    assert.deepEqual([draft.agent, draft.event, draft.disabledAgent], ["visit-summary", "visit.closed", "off"]);
    assert.ok(draft.notes.includes(DISABLED_NOTE));
    assert.equal(draft.id, row.data.proposalId);
    assert.deepEqual(await f.jobAudits(), [["success", "visit-summary", 1, null, "visit.closed"]]);
  });
}
