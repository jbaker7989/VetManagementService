// #261 integration on the real SQLite and PostgreSQL 16 authorities: a switch reaches every open job of its agent even
// when they span more than one listState page (pages capped by the seam at 2 rows, as the adapters cap them at 10,000),
// leaves other agents' rows alone, and stays one atomic change with its audit count.
import test from "node:test";
import assert from "node:assert/strict";
import { JOBS_TABLE } from "../lib/agents/jobRecords.js";
import { PROVIDER_UNAVAILABLE } from "../lib/agents/providerOutage.js";
import { WORKFLOW_ACTIONS } from "../lib/workflowAudit.js";
import { ADAPTERS, twoProcesses } from "./helpers/durableAdapters.js";
import { clinicOver, processOver } from "./helpers/ma15.js";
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
const set = (store, state) => store.setAgentState("visit-summary", state, { actor: ADMIN, reason: "incident" });
const close = (f) => f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });

// Stop one operation between writes while the other real connection commits the switch.
const barrier = () => {
  const entered = Promise.withResolvers();
  const released = Promise.withResolvers();
  return { entered: entered.promise, release: released.resolve, wait: async () => { entered.resolve(); await released.promise; } };
};

for (const [name, factory, skip] of ADAPTERS) {
  test(`#261 integration (${name}): pause, resume and off reach every job across pages; other agents are untouched`, { skip }, async (t) => {
    const { first } = await twoProcesses(t, factory);
    await queued(first);
    const [deferred, held, expired] = (await jobs(first)).filter((row) => row.agentId === "visit-summary").map((row) => row.visitId);
    const deadline = await first.authority.write(async (tx) => {
      const now = await tx.now();
      const nextAt = now + 60_000;
      for (const row of await tx.listState(JOBS_TABLE, { owner: "open" })) {
        if (row.data.agentId !== "visit-summary") continue;
        if (row.data.visitId === deferred) await tx.putState(JOBS_TABLE, { ...row, data: { ...row.data, status: "deferred", nextAt } });
        if (row.data.visitId === held) await tx.putState(JOBS_TABLE, { ...row, data: { ...row.data, status: "held", heldFrom: "queued" } });
        if (row.data.visitId === expired) await tx.putState(JOBS_TABLE, { ...row, expiresAt: now });
      }
      return nextAt;
    });
    const pages = [];
    clampStatePages(first.authority, 2, { methods: ["write"], observe: (table, options, page) => {
      assert.equal(table, JOBS_TABLE);
      assert.equal(options.owner, "open");
      assert.ok(options.limit <= 1_000);
      pages.push([options.afterSeq, page.length, page.at(-1)?.seq]);
    } });
    const checkPages = () => {
      assert.deepEqual(pages.map((entry) => entry[1]), [2, 2, 2, 2, 1, 0]);
      assert.deepEqual(pages.map((entry) => entry[0]), [0, ...pages.slice(0, -1).map((entry) => entry[2])]);
      pages.length = 0;
    };
    assert.equal((await set(first, "paused")).count, VISITS - 2);
    checkPages();
    let rows = await jobs(first);
    assert.deepEqual(of(rows, "visit-summary"), ["held", "held", "held", "held", "queued"]);
    assert.deepEqual(of(rows, "bill-draft"), Array(VISITS).fill("queued"), "another agent's interleaved rows are untouched");
    assert.equal((await set(first, "on")).count, VISITS - 1);
    checkPages();
    rows = await jobs(first);
    assert.deepEqual(of(rows, "visit-summary"), ["deferred", "queued", "queued", "queued", "queued"]);
    assert.equal(rows.find((row) => row.visitId === deferred && row.agentId === "visit-summary").nextAt, deadline);
    assert.equal((await set(first, "off")).count, VISITS - 1);
    checkPages();
    rows = await jobs(first);
    assert.deepEqual(of(rows, "visit-summary"), ["queued", "skipped", "skipped", "skipped", "skipped"]);
    assert.deepEqual(rows.filter((row) => row.agentId === "visit-summary" && row.owner === "open").map((row) => row.visitId), [expired]);
    const counts = (await first.listAuditEvents({ action: "agent.switch" })).slice(-3).map((e) => [e.metadata.agentState, e.metadata.count]);
    assert.deepEqual(counts, [["paused", 3], ["on", 4], ["off", 4]], "the audit count is every live row moved");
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

  for (const ordering of ["before claim", "with an unadmitted reservation", "after admission"]) {
    test(`#261 integration (${name}): off commits ${ordering}`, { skip, timeout: 15_000 }, async (t) => {
      const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
      const gate = barrier();
      const admitted = ordering === "after admission";
      const beforeClaim = ordering === "before claim";
      const worker = processOver(f.second, {
        runModel: f.runModel,
        wrapState: (state) => beforeClaim ? { ...state, claim: async (...args) => { await gate.wait(); return state.claim(...args); } } : state,
        wrapWorkflow: (workflow) => beforeClaim ? workflow : { ...workflow, startRun: async (...args) => {
          if (!admitted) await gate.wait();
          const run = await workflow.startRun(...args);
          if (admitted) await gate.wait();
          return run;
        } },
      });
      await close(f);
      const running = worker.jobs.runOnce();
      const starts = () => f.first.listAuditEvents({ action: WORKFLOW_ACTIONS.runStart });
      try {
        await Promise.race([gate.entered, running.then(() => assert.fail("worker ended before the barrier"))]);
        assert.equal((await f.row("visit-summary")).data.status, beforeClaim ? "queued" : "running");
        assert.equal((await starts()).length, admitted ? 1 : 0);
        assert.deepEqual(f.calls, []);
        assert.equal((await set(f.first, "off")).count, beforeClaim ? 1 : 0);
        assert.equal((await f.first.listAuditEvents({ action: "agent.switch" })).at(-1).metadata.count, beforeClaim ? 1 : 0);
      } finally {
        gate.release();
        await running;
      }
      const row = await f.row("visit-summary");
      assert.deepEqual(f.calls, admitted ? ["visit-summary"] : [], "off blocked every fresh run");
      assert.equal((await starts()).length, admitted ? 1 : 0);
      assert.equal(row.data.status, admitted ? "drafted" : "skipped");
      assert.equal(row.owner, f.visitId);
      const audits = await f.jobAudits();
      assert.deepEqual(audits.map(([outcome, , , reason]) => [outcome, reason]), beforeClaim ? [] : admitted ? [["success", null]] : [["denied", "cancelled"]]);
      const drafts = await f.drafts(worker.gate);
      assert.deepEqual(drafts.map((draft) => draft.disabledAgent), admitted ? ["off"] : []);
      await worker.gate.cancelAll();
    });
  }

  for (const [nextState, status] of [["paused", "held"], ["off", "skipped"]]) {
    test(`#261 integration (${name}): ${nextState} wins over a late ${nextState === "off" ? "deferral" : "retry"}`, { skip, timeout: 15_000 }, async (t) => {
      const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
      const gate = barrier();
      const outage = nextState === "off";
      const worker = processOver(f.second, {
        runModel: async () => {
          if (outage) await gate.wait();
          throw Object.assign(new Error("synthetic provider error"), outage ? { code: PROVIDER_UNAVAILABLE } : {});
        },
        wrapStore: (store) => Object.assign(Object.create(store), { appendAuditEvent: async (input, options) => {
          if (!outage && input.action === "agent.job") await gate.wait();
          return store.appendAuditEvent(input, options);
        } }),
      });
      await close(f);
      const running = worker.jobs.runOnce();
      try {
        await Promise.race([gate.entered, running.then(() => assert.fail("worker ended before the barrier"))]);
        assert.equal((await set(f.first, nextState)).count, 0);
      } finally {
        gate.release();
        await running;
      }
      const row = await f.row("visit-summary");
      assert.equal(row.data.status, status);
      assert.equal(row.owner, outage ? f.visitId : "open");
      if (!outage) assert.ok(row.data.nextAt > Date.parse(row.data.finishedAt), "pause keeps the retry delay");
    });
  }

  test(`#261 integration (${name}): an expired reservation cannot admit a run before another worker claims it`, { skip, timeout: 15_000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    const gate = barrier();
    const worker = processOver(f.second, { runModel: f.runModel, wrapWorkflow: (workflow) => ({
      ...workflow,
      async startRun(...args) {
        await gate.wait();
        return workflow.startRun(...args);
      },
    }) });
    await close(f);
    const running = worker.jobs.runOnce();
    try {
      await Promise.race([gate.entered, running.then(() => assert.fail("worker ended before the barrier"))]);
      const job = await f.row("visit-summary");
      await f.due(job.id, { leaseUntil: 0 });
    } finally {
      gate.release();
      await running;
    }
    assert.deepEqual(f.calls, []);
    assert.deepEqual(await f.first.listAuditEvents({ action: WORKFLOW_ACTIONS.runStart }), []);
    assert.equal(await f.a.jobs.runOnce(), true);
    assert.deepEqual(f.calls, ["visit-summary"]);
    assert.equal((await f.row("visit-summary")).data.status, "drafted");
    await f.a.gate.cancelAll();
  });
}
