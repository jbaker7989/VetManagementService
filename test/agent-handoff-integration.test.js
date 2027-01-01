// #56 MA-14 integration: the hand-off engine over the real SQLite storage authority. Persisted parent/depth tree,
// trusted initiator and run id on every row, audited refusals with no message row, a controlled callee timeout, the
// run-budget boundary, a pre-#56 database upgraded in place, and archive projection/verification of both row shapes.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createStore, AUTHORITY_FILE } from "../lib/store.js";
import { createTempStore, TEST_CLINIC_LOCATION } from "./helpers/app.js";
import { handoffRegistry } from "./helpers/handoffRegistry.js";
import { openRetainedSource } from "../lib/storage/retainedTables.js";
import { projectRetainedRow, retainedRecordProblems } from "../lib/archive/retainedRecords.js";
import { createAuthorityRetainedSource } from "../lib/archive/authorityRetainedSource.js";
import { sqliteFactory } from "./storage-contract/sqliteFactory.js";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const handoff = await import("../lib/agents/handoff.js").catch(() => ({}));
const SERVICE = Object.freeze({ type: "system", id: "agent-workflow", clinicId: null, role: "service" });
const EXEC = Object.freeze({ type: "system", id: "agent", clinicId: null, role: "service" });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function setup(t, options = {}) {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const registry = handoffRegistry(t, options);
  const engine = handoff.createHandoffs({ store: temp.store, registry, executor: EXEC, clinicId: null, ...options.engine });
  const root = (agentId = "visit-summary", initiator = SERVICE) => engine.root({ caller: "workflow", agentId, runId: "run-56", conversationId: "c-56", initiator });
  const messages = async () => temp.store.listAgentMessages({ conversationId: "c-56" });
  const refusals = async () => temp.store.listAuditEvents({ action: "agent.handoff_refused" });
  return { temp, registry, engine, root, messages, refusals };
}

test("56 integration AC2/AC3/AC4: a two-hop chain persists as a parent/depth tree with the root initiator and run id", async (t) => {
  const f = await setup(t);
  const run = async ({ agentId, handoff: next }) => (agentId === "visit-summary" ? `summary(${(await next("bill-draft", "bill please")).text})` : "lines");
  const result = await f.engine.hop(f.root(), { callee: "visit-summary", content: "summarize", run });
  assert.equal(result.text, "summary(lines)");
  const rows = await f.messages();
  assert.deepEqual(rows.map((r) => [r.kind, r.fromAgent, r.toAgent, r.depth]), [
    ["request", "workflow", "visit-summary", 1], ["request", "visit-summary", "bill-draft", 2],
    ["response", "bill-draft", "visit-summary", 2], ["response", "visit-summary", "workflow", 1]]);
  const [root, child, childReply, rootReply] = rows;
  assert.equal(root.parentMessageId, null);
  assert.equal(child.parentMessageId, root.messageId, "the callee's request names the calling hop");
  assert.equal(childReply.parentMessageId, child.messageId);
  assert.equal(rootReply.parentMessageId, root.messageId);
  assert.equal(result.requestMessageId, root.messageId);
  for (const row of rows) {
    assert.equal(row.runId, "run-56");
    assert.deepEqual(row.initiator, SERVICE);
  }
  assert.deepEqual(await f.temp.store.verifyAgentMessages(), { ok: true, count: 4 });
  const events = await f.temp.store.listAuditEvents({ action: "agent.message" });
  assert.ok(events.every((e) => e.runId === "run-56" && e.initiator.id === "agent-workflow"));
});

test("56 integration AC1/AC2/AC4: unlisted, cyclic, too-deep and over-permission hops are refused, audited and never sent", async (t) => {
  const f = await setup(t);
  const attempts = [];
  const run = async ({ agentId, handoff: next }) => {
    if (agentId === "visit-summary") {
      for (const callee of ["owner-reminder", "rx-recommendation", "bill-draft"]) {
        try { attempts.push([callee, (await next(callee, `to ${callee}`)).text]); } catch (error) { attempts.push([callee, error.reason]); }
      }
      return "done";
    }
    if (agentId === "bill-draft") {
      for (const callee of ["visit-summary", "triage"]) {
        try { await next(callee, `to ${callee}`); attempts.push([callee, "ran"]); } catch (error) { attempts.push([`bill-draft->${callee}`, error.reason]); }
      }
      return "lines";
    }
    return "unexpected";
  };
  await f.engine.hop(f.root(), { callee: "visit-summary", content: "go", run });
  assert.deepEqual(attempts, [["owner-reminder", "pair_not_allowed"], ["rx-recommendation", "initiator_not_permitted"],
    ["bill-draft->visit-summary", "cycle"], ["bill-draft->triage", "depth_exceeded"], ["bill-draft", "lines"]]);
  const refusals = await f.refusals();
  assert.deepEqual(refusals.map((e) => [e.outcome, e.metadata.fromAgent, e.metadata.toAgent, e.metadata.reason, e.metadata.depth]), [
    ["denied", "visit-summary", "owner-reminder", "pair_not_allowed", 2], ["denied", "visit-summary", "rx-recommendation", "initiator_not_permitted", 2],
    ["denied", "bill-draft", "visit-summary", "cycle", 3], ["denied", "bill-draft", "triage", "depth_exceeded", 3]]);
  assert.ok(refusals.every((e) => e.runId === "run-56" && e.initiator.id === "agent-workflow" && !JSON.stringify(e).includes("to ")), "codes only, no content");
  const sentTo = (await f.messages()).filter((r) => r.kind === "request").map((r) => r.toAgent);
  assert.deepEqual(sentTo, ["visit-summary", "bill-draft"], "refused hops leave no agent_messages row");
});

test("56 integration AC5: a hung callee times out on its own hop timer, is recorded, and its late answer is discarded", async (t) => {
  const f = await setup(t, { timeoutMs: { "bill-draft": 50 } });
  let aborted = false;
  const run = async ({ agentId, signal, handoff: next }) => {
    if (agentId === "visit-summary") {
      try { await next("bill-draft", "slow"); } catch (error) { return `bill-draft ${error.reason}`; }
      return "no timeout";
    }
    signal.addEventListener("abort", () => { aborted = true; });
    await sleep(200);
    return "late lines";
  };
  const result = await f.engine.hop(f.root(), { callee: "visit-summary", content: "go", run });
  assert.equal(result.text, "bill-draft timeout");
  assert.equal(aborted, true, "the hop's signal aborts the callee");
  await sleep(250);
  const rows = await f.messages();
  const child = rows.find((r) => r.toAgent === "bill-draft");
  const childRows = rows.filter((r) => r.parentMessageId === child.messageId);
  assert.deepEqual(childRows.map((r) => [r.kind, r.fromAgent, r.toAgent, r.depth, r.content]), [["error", "bill-draft", "visit-summary", 2, "The bill-draft hand-off timed out."]]);
  assert.ok(!rows.some((r) => r.content === "late lines"));
});

test("56 integration AC5: a callee still running after its hop timed out cannot start another hop", async (t) => {
  const f = await setup(t, { timeoutMs: { "bill-draft": 50 } });
  let late;
  const finished = new Promise((resolve) => { late = resolve; });
  const run = async ({ agentId, handoff: next }) => {
    if (agentId === "visit-summary") {
      try { await next("bill-draft", "slow"); } catch (error) { return error.reason; }
      return "no timeout";
    }
    await sleep(120); // ignores its abort signal, then tries to hand off from the closed hop
    try { await next("triage", "late hop"); late("ran"); } catch (error) { late(error.reason); }
    return "late";
  };
  assert.equal((await f.engine.hop(f.root(), { callee: "visit-summary", content: "go", run })).text, "timeout");
  assert.equal(await finished, "cancelled");
  assert.ok(!(await f.messages()).some((r) => r.toAgent === "triage"));
  assert.equal((await f.refusals()).at(-1).metadata.reason, "cancelled");
});

test("56 integration AC5: the whole chain shares the root run budget; once spent, the next hop is refused", async (t) => {
  const f = await setup(t);
  const outcomes = [];
  const run = async ({ agentId, meter, handoff: next }) => {
    // visit-summary's registry budget allows one tool call for the whole run; the callee spends it, then a second.
    if (agentId === "visit-summary") {
      try { await next("bill-draft", "first"); outcomes.push("first ok"); } catch (error) { outcomes.push(`first ${error.reason}`); }
      try { await next("bill-draft", "second"); outcomes.push("second ok"); } catch (error) { outcomes.push(`second ${error.reason}`); }
      return "summary";
    }
    meter.observe({ type: "tool_execution_start" });
    meter.observe({ type: "tool_execution_start" });
    return "lines";
  };
  await assert.rejects(f.engine.hop(f.root(), { callee: "visit-summary", content: "go", run }), (error) => error.code === "HANDOFF_FAILED" && error.reason === "budget_exceeded");
  assert.deepEqual(outcomes, ["first budget_exceeded", "second budget_exhausted"]);
  const rows = await f.messages();
  assert.deepEqual(rows.filter((r) => r.kind === "error").map((r) => [r.fromAgent, r.depth, r.content]), [
    ["bill-draft", 2, "The bill-draft agent exceeded the run budget."], ["visit-summary", 1, "The visit-summary agent exceeded the run budget."]]);
  assert.equal((await f.refusals()).at(-1).metadata.reason, "budget_exhausted");
});

test("56 integration AC1: a log failure stops the hop before the callee runs; nothing unlogged is sent", async (t) => {
  const f = await setup(t);
  let ran = false;
  const failing = { ...f.temp.store, appendAgentMessage: async () => { throw Object.assign(new Error("down"), { code: "STORAGE_UNAVAILABLE" }); } };
  const engine = handoff.createHandoffs({ store: failing, registry: f.registry, executor: EXEC });
  const root = engine.root({ caller: "workflow", agentId: "visit-summary", runId: "run-56", conversationId: "c-56", initiator: SERVICE });
  await assert.rejects(engine.hop(root, { callee: "visit-summary", content: "go", run: async () => { ran = true; return "x"; } }), (error) => error.reason === "log_unavailable");
  assert.equal(ran, false);
});

test("56 integration AC3: a pre-#56 authority upgrades in place; legacy and hop rows verify, archive and re-hash together", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const vet = { type: "staff", id: "vet-1", clinicId: null, role: "veterinarian" };
  await temp.store.appendAgentMessage({ conversationId: "c-old", fromAgent: "ask-rx", toAgent: "rx-recommendation", kind: "request", content: "legacy", initiator: vet }, { actor: EXEC });
  await temp.store.close();
  const file = path.join(path.dirname(temp.patientsPath), AUTHORITY_FILE);
  const db = new DatabaseSync(file);
  db.exec("ALTER TABLE agent_messages DROP COLUMN parent_message_id; ALTER TABLE agent_messages DROP COLUMN depth");
  db.close();
  const store = createStore({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath, clinicLocation: TEST_CLINIC_LOCATION });
  t.after(() => store.close?.());
  const root = await store.appendAgentMessage({ conversationId: "c-new", fromAgent: "workflow", toAgent: "visit-summary", kind: "request", content: "new", initiator: SERVICE, depth: 1 }, { actor: EXEC });
  await store.appendAgentMessage({ conversationId: "c-new", fromAgent: "visit-summary", toAgent: "bill-draft", kind: "request", content: "child", initiator: SERVICE, depth: 2, parentMessageId: root.messageId }, { actor: EXEC });
  const rows = await store.listAgentMessages();
  assert.deepEqual(rows.map((r) => [r.content, r.parentMessageId, r.depth]), [["legacy", undefined, undefined], ["new", null, 1], ["child", root.messageId, 2]], "a legacy row reads back exactly as before");
  assert.deepEqual(await store.verifyAgentMessages(), { ok: true, count: 3 });
  const source = openRetainedSource({ file });
  t.after(() => source.close());
  const archived = source.listRows("agent_messages").map((row) => projectRetainedRow("agent_messages", row, { clinicId: "north" }));
  assert.deepEqual(archived.map((r) => [r.row.parent_message_id, r.row.depth]), [[null, null], [null, 1], [root.messageId, 2]]);
  const { sourceRowHash } = await import("../lib/archive/verify.js");
  for (const record of archived) {
    assert.deepEqual(retainedRecordProblems(record, { clinicId: "north", table: "agent_messages" }), []);
    assert.equal(sourceRowHash("agent_messages", record.row), record.row.hash);
  }
  // A record archived before #56 (no hop columns) still passes the record allowlist.
  const { parent_message_id: _p, depth: _d, ...legacyRow } = archived[0].row;
  assert.deepEqual(retainedRecordProblems({ ...archived[0], row: legacyRow }, { clinicId: "north", table: "agent_messages" }), []);
  assert.deepEqual(retainedRecordProblems({ ...archived[0], row: { ...legacyRow, depth: 1 } }, { clinicId: "north", table: "agent_messages" }), ["record_not_allowlisted"]);
});

test("56 integration AC1/AC4: a callee switched off for the clinic (MA-16) cannot be reached by a hand-off", async (t) => {
  const f = await setup(t, { engine: { isEnabled: async (agentId) => agentId !== "bill-draft" } });
  const run = async ({ agentId, handoff: next }) => {
    if (agentId !== "visit-summary") return "unexpected";
    try { await next("bill-draft", "x"); return "ran"; } catch (error) { return error.reason; }
  };
  assert.equal((await f.engine.hop(f.root(), { callee: "visit-summary", content: "go", run })).text, "agent_off");
  assert.deepEqual((await f.refusals()).map((e) => [e.metadata.toAgent, e.metadata.reason]), [["bill-draft", "agent_off"]]);
  assert.ok(!(await f.messages()).some((r) => r.toAgent === "bill-draft"));
});

// The same hop tree through both storage adapters (PostgreSQL: migration 008), including the authority archive source.
const ADAPTERS = [["SQLite", sqliteFactory, false], ["PostgreSQL", async (t) => (await import("./storage-contract/postgresFactory.js")).postgresFactory(t),
  process.env.VET_PG_TEST_URL ? false : "set VET_PG_TEST_URL to run against PostgreSQL 16"]];
for (const [name, factory, skip] of ADAPTERS) {
  test(`56 integration AC3 (${name}): hop parent and depth round-trip, verify and archive through the storage adapter`, { skip }, async (t) => {
    const fixture = await factory(t);
    const store = fixture.makeStore();
    const engine = handoff.createHandoffs({ store, registry: handoffRegistry(t), executor: EXEC });
    const root = engine.root({ caller: "workflow", agentId: "visit-summary", runId: "run-56", conversationId: "c-56", initiator: SERVICE });
    await engine.hop(root, { callee: "visit-summary", content: "go", run: async ({ agentId, handoff: next }) => (agentId === "visit-summary" ? (await next("bill-draft", "lines?")).text : "lines") });
    const rows = await store.listAgentMessages({ conversationId: "c-56" });
    assert.deepEqual(rows.map((r) => [r.toAgent, r.kind, r.depth]), [["visit-summary", "request", 1], ["bill-draft", "request", 2], ["visit-summary", "response", 2], ["workflow", "response", 1]]);
    assert.equal(rows[1].parentMessageId, rows[0].messageId);
    assert.deepEqual(await store.verifyAgentMessages(), { ok: true, count: 4 });
    const filtered = await store.listAgentMessages({ filters: { conversationId: "c-56" } });
    assert.deepEqual(filtered.map((r) => r.depth), [1, 2, 2, 1], "the viewer's filtered query carries the hop fields too");
    const source = createAuthorityRetainedSource({ authority: fixture.authority });
    const { sourceRowHash } = await import("../lib/archive/verify.js");
    const archived = (await source.listRows("agent_messages", { afterSeq: 0, limit: 100 })).map((row) => projectRetainedRow("agent_messages", row, { clinicId: "north" }));
    assert.deepEqual(archived.map((r) => r.row.depth), [1, 2, 2, 1]);
    for (const record of archived) assert.equal(sourceRowHash("agent_messages", record.row), record.row.hash);
  });
}

for (const [name, factory, skip] of ADAPTERS) {
  test(`254 integration AC1/AC3 (${name}): a caller mutation leaves permitted and refused hops attributed to the root`, { skip }, async (t) => {
    const fixture = await factory(t);
    const store = fixture.makeStore();
    const clinicId = "north", runId = "run-254", conversationId = "c-254";
    const expected = { ...SERVICE, clinicId };
    const original = { ...expected };
    const engine = handoff.createHandoffs({ store, registry: handoffRegistry(t), executor: { ...EXEC, clinicId }, clinicId });
    const root = engine.root({ caller: "workflow", agentId: "visit-summary", runId, conversationId, initiator: original });
    const calls = [];
    let rxOutcome;
    let billOutcome;
    const run = async ({ agentId, handoff: next }) => {
      calls.push(agentId);
      if (agentId !== "visit-summary") return "lines";
      Object.assign(original, { type: "staff", id: "vet-9", role: "veterinarian" });
      try { await next("rx-recommendation", "dose?"); rxOutcome = "rx ran"; }
      catch (error) { rxOutcome = error.reason; }
      original.clinicId = "south";
      try { billOutcome = (await next("bill-draft", "lines?")).text; }
      catch (error) { billOutcome = error.reason; }
      finally { original.clinicId = clinicId; }
      return "summary";
    };
    await engine.hop(root, { callee: "visit-summary", content: "go", run });
    assert.deepEqual([rxOutcome, billOutcome], ["initiator_not_permitted", "lines"]);
    assert.deepEqual(calls, ["visit-summary", "bill-draft"]);

    const rows = await store.listAgentMessages({ conversationId });
    assert.deepEqual(rows.map(({ kind, fromAgent, toAgent }) => [kind, fromAgent, toAgent]), [
      ["request", "workflow", "visit-summary"], ["request", "visit-summary", "bill-draft"],
      ["response", "bill-draft", "visit-summary"], ["response", "visit-summary", "workflow"],
    ]);
    const events = await store.listAuditEvents({ action: "agent.message" });
    assert.equal(events.length, rows.length);
    for (const row of rows) {
      const event = events.find(({ eventId }) => eventId === row.eventId);
      assert.deepEqual([row.initiator, row.runId], [expected, runId]);
      assert.deepEqual([event?.initiator, event?.runId, event?.clinicId, event?.target.id], [expected, runId, clinicId, row.messageId]);
    }
    const refusals = await store.listAuditEvents({ action: "agent.handoff_refused" });
    assert.equal(refusals.length, 1);
    const [refusal] = refusals;
    assert.deepEqual([refusal.initiator, refusal.runId, refusal.clinicId, refusal.outcome, refusal.metadata.reason, refusal.metadata.toAgent],
      [expected, runId, clinicId, "denied", "initiator_not_permitted", "rx-recommendation"]);
  });
}

for (const [name, factory, skip] of ADAPTERS) {
  test(`254 integration AC1/AC3 (${name}): retries retain the issued identity and invalid envelopes have no attribution`, { skip }, async (t) => {
    const { makeStore } = await factory(t);
    const store = makeStore();
    await store.bindClinic("north");
    const executor = { ...EXEC, clinicId: "north" };
    const expected = { ...SERVICE, clinicId: "north" };
    const source = { ...expected, scopes: ["chat"] };
    const engine = handoff.createHandoffs({ store, registry: handoffRegistry(t), executor });
    const runId = "run-254-retry", conversationId = "c-254-retry";
    const root = engine.root({ caller: "workflow", agentId: "visit-summary", runId, conversationId, initiator: source });
    Object.assign(source, { id: "changed", clinicId: "south", role: "staff" });
    const hop = (envelope, run) => engine.hop(envelope, { callee: "visit-summary", content: "summarize", run });
    await assert.rejects(hop(root, async () => { throw new Error("synthetic failure"); }), { reason: "agent_error", logged: true });

    delete source.role;
    source.scopes.push("read");
    assert.equal((await hop(root, async () => "summary")).text, "summary");

    const restored = JSON.parse(JSON.stringify(root));
    await assert.rejects(hop(restored, async () => assert.fail("unissued envelope reached runner")), { reason: "invalid" });
    const [refusal, ...others] = await store.listAuditEvents({ action: "agent.handoff_refused" });
    assert.deepEqual(others, []);
    assert.deepEqual([refusal.outcome, refusal.actor, refusal.initiator, refusal.runId, refusal.metadata],
      ["denied", executor, undefined, undefined, { reason: "invalid", toAgent: "visit-summary" }]);

    const rows = await store.listAgentMessages({ conversationId });
    assert.deepEqual(rows.map(({ kind, initiator, runId: messageRunId }) => [kind, initiator, messageRunId]),
      ["request", "error", "request", "response"].map((kind) => [kind, expected, runId]));
    const events = await store.listAuditEvents({ action: "agent.message" });
    const byId = new Map(events.map((event) => [event.eventId, event]));
    assert.equal(events.length, rows.length);
    for (const { eventId, messageId } of rows) {
      const { actor, initiator, runId: eventRunId, target } = byId.get(eventId);
      assert.deepEqual([actor, initiator, eventRunId, target.id], [executor, expected, runId, messageId]);
    }
  });
}

for (const [name, factory, skip] of ADAPTERS) {
  test(`255 integration AC1–AC3 (${name}): the stored clinic governs handoff authorization and attribution`, { skip }, async (t) => {
    const store = (await factory(t)).makeStore();
    await store.bindClinic("north");
    const executor = { ...EXEC, clinicId: "north" };
    const registry = handoffRegistry(t);
    const staff = { type: "staff", id: "desk-255", role: "staff" };
    const cases = [
      { label: "configured-missing", clinicId: "north", identity: staff, expected: "denied" },
      { label: "configured-foreign", clinicId: "north", identity: { ...staff, clinicId: "south" }, expected: "denied" },
      { label: "stored-missing", identity: { ...staff, clinicId: null }, expected: "denied" },
      { label: "stored-foreign", identity: { ...staff, clinicId: "south" }, expected: "denied" },
      { label: "stale-config", clinicId: "south", identity: { ...staff, clinicId: "south" }, expected: "denied" },
      { label: "empty", identity: { ...staff, clinicId: "" }, expected: "invalid" },
      { label: "malformed", identity: { ...staff, clinicId: "north/south" }, expected: "invalid" },
      { label: "same-clinic-staff", identity: { ...staff, clinicId: "north" }, expected: "allowed" },
      { label: "same-clinic-service", clinicId: "north", identity: { ...SERVICE, clinicId: "north" }, expected: "allowed" },
    ];
    for (const { label, clinicId, identity, expected } of cases) {
      await t.test(label, async () => {
        const engine = handoff.createHandoffs({ store, registry, executor, clinicId });
        const runId = `run-255-${label}`;
        const conversationId = `conversation-255-${label}`;
        const makeRoot = (initiator) => engine.root({ caller: "workflow", agentId: "visit-summary", runId, conversationId, initiator });
        const calls = [];
        if (expected === "invalid") {
          assert.throws(() => makeRoot(identity), { name: "TypeError", message: "Hand-off root requires a valid trusted initiator" });
        } else {
          const source = { ...identity };
          const root = makeRoot(source);
          assert.ok(Object.isFrozen(root.initiator));
          Object.assign(source, { clinicId: expected === "denied" ? "north" : "south", id: "changed", role: "admin" });
          const hop = engine.hop(root, { callee: "visit-summary", content: "summarize", run: async ({ agentId }) => {
            calls.push(agentId);
            return "summary";
          } });
          if (expected === "denied") await assert.rejects(hop, { code: "HANDOFF_REFUSED", reason: "clinic_mismatch" });
          else assert.equal((await hop).text, "summary");
        }

        const messages = await store.listAgentMessages({ conversationId });
        const events = (await store.listAuditEvents()).filter((event) => event.runId === runId);
        assert.ok(events.every((event) => event.clinicId === "north" && event.actor.id === executor.id));
        if (expected === "allowed") {
          assert.deepEqual(calls, ["visit-summary"]);
          assert.deepEqual(messages.map(({ kind, initiator }) => [kind, initiator]), [["request", identity], ["response", identity]]);
          assert.deepEqual(events.map(({ action, eventId, target, initiator }) => [action, eventId, target.id, initiator]),
            messages.map(({ eventId, messageId }) => ["agent.message", eventId, messageId, identity]));
        } else {
          assert.deepEqual(calls, []);
          assert.deepEqual(messages, []);
          assert.deepEqual(events.map(({ action, outcome, actor, initiator, metadata }) => ({ action, outcome, actor, initiator, metadata })),
            expected === "invalid" ? [] : [{ action: "agent.handoff_refused", outcome: "denied", actor: executor, initiator: undefined,
              metadata: { reason: "clinic_mismatch", depth: 1, fromAgent: "workflow", toAgent: "visit-summary" } }]);
        }
      });
    }
  });
}

test("56 review integration AC4: a clinic-bound engine refuses and audits initiators with a missing or different clinic", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const engine = handoff.createHandoffs({ store: temp.store, registry: handoffRegistry(t), executor: EXEC, clinicId: "north" });
  let ran = 0;
  for (const clinicId of [null, "south"]) {
    const root = engine.root({ caller: "workflow", agentId: "visit-summary", runId: `run-${clinicId}`, conversationId: "c-56", initiator: { ...SERVICE, clinicId } });
    await assert.rejects(engine.hop(root, { callee: "visit-summary", content: "go", run: async () => { ran++; return "x"; } }), (error) => error.reason === "clinic_mismatch");
  }
  assert.equal(ran, 0);
  assert.equal((await temp.store.listAgentMessages({ conversationId: "c-56" })).length, 0);
  const refusals = await temp.store.listAuditEvents({ action: "agent.handoff_refused" });
  assert.deepEqual(refusals.map((e) => [e.metadata.reason, e.initiator]), [["clinic_mismatch", undefined], ["clinic_mismatch", undefined]], "the unverified initiator is not attributed");
});

// Legacy bytes: test/fixtures/pre56/authority.sqlite was written by the pre-#56 code (generate.mjs) and has never been
// opened by #56 code, so agent_messages has no hop columns.
const PRE56 = fileURLToPath(new URL("./fixtures/pre56/authority.sqlite", import.meta.url));
const legacyCopy = (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "vet-pre56-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, AUTHORITY_FILE);
  copyFileSync(PRE56, file);
  return file;
};
const digest = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

test("56 review integration AC3: never-opened pre-#56 bytes have no hop columns and archive read-only with NULL hop fields and unchanged hashes", async (t) => {
  const file = legacyCopy(t);
  const before = digest(file);
  const probe = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual(probe.prepare("PRAGMA table_info(agent_messages)").all().map((c) => c.name).filter((c) => ["parent_message_id", "depth"].includes(c)), []);
  probe.close();
  const source = openRetainedSource({ file });
  t.after(() => source.close());
  const rows = source.listRows("agent_messages");
  assert.equal(rows.length, 3);
  const { sourceRowHash } = await import("../lib/archive/verify.js");
  for (const row of rows) {
    const record = projectRetainedRow("agent_messages", row, { clinicId: "north" });
    assert.deepEqual([record.row.parent_message_id, record.row.depth], [null, null]);
    assert.deepEqual(retainedRecordProblems(record, { clinicId: "north", table: "agent_messages" }), []);
    assert.equal(sourceRowHash("agent_messages", record.row), record.row.hash, "the pre-#56 hash still verifies");
  }
  assert.equal(digest(file), before, "the read-only archive source never upgrades or writes the file");
});

const PG_SKIP = process.env.VET_PG_TEST_URL ? false : "set VET_PG_TEST_URL to run against PostgreSQL 16";
test("56 review integration AC3 (PostgreSQL): sqlite->pg migration of never-opened pre-#56 bytes keeps NULL hop fields, chains and archive hashes", { skip: PG_SKIP }, async (t) => {
  const file = legacyCopy(t);
  const before = digest(file);
  const { postgresFactory } = await import("./storage-contract/postgresFactory.js");
  const { migrateSqliteToPg } = await import("../scripts/migrate-sqlite-to-pg.js");
  const target = await postgresFactory(t);
  const report = await migrateSqliteToPg({ from: file, pool: target.pool, schema: target.authority.schema });
  assert.equal(report.ok, true, JSON.stringify(report.problems));
  assert.equal(report.status, "migrated");
  assert.equal(report.chains.agent_messages, "ok");
  assert.deepEqual(report.tables.filter((row) => row.count !== "match" || row.checksum !== "match"), []);
  assert.equal(digest(file), before, "the source file is never written");
  const { rows: raw } = await target.pool.query(`SELECT parent_message_id, depth FROM ${target.authority.schema}.agent_messages ORDER BY seq`);
  assert.deepEqual(raw, [1, 2, 3].map(() => ({ parent_message_id: null, depth: null })));
  const store = createStore({ patientsPath: path.join(target.directory, "patients.json"), visitsPath: path.join(target.directory, "visits.json"), authority: target.make(), clinicLocation: TEST_CLINIC_LOCATION });
  const legacy = await store.listAgentMessages();
  assert.ok(legacy.every((r) => !("depth" in r) && !("parentMessageId" in r)), "legacy rows read back without hop fields");
  assert.deepEqual(await store.verifyAgentMessages(), { ok: true, count: 3 });
  // Hop rows continue the same chain after cutover, and every row archives and re-hashes.
  const actor = { type: "system", id: "fixture", role: "service", clinicId: null };
  const service = { type: "system", id: "agent-workflow", role: "service", clinicId: legacy[0].initiator.clinicId ?? null };
  const rootRow = await store.appendAgentMessage({ conversationId: "c-after", fromAgent: "workflow", toAgent: "visit-summary", kind: "request", content: "after", initiator: service, depth: 1 }, { actor });
  await store.appendAgentMessage({ conversationId: "c-after", fromAgent: "visit-summary", toAgent: "bill-draft", kind: "request", content: "child", initiator: service, depth: 2, parentMessageId: rootRow.messageId }, { actor });
  assert.deepEqual(await store.verifyAgentMessages(), { ok: true, count: 5 });
  const { sourceRowHash } = await import("../lib/archive/verify.js");
  const archived = (await createAuthorityRetainedSource({ authority: target.authority }).listRows("agent_messages", { afterSeq: 0, limit: 100 }))
    .map((row) => projectRetainedRow("agent_messages", row, { clinicId: "north" }));
  assert.deepEqual(archived.map((r) => [r.row.parent_message_id, r.row.depth]), [[null, null], [null, null], [null, null], [null, 1], [rootRow.messageId, 2]]);
  for (const record of archived) assert.equal(sourceRowHash("agent_messages", record.row), record.row.hash);
});
