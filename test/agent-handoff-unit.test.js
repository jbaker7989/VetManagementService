// #56 MA-14 unit tests: hand-off authorization, depth/cycle limits, permission intersection, envelope integrity,
// per-hop timeout and run-budget decisions, and the legacy-compatible hop fields of the agent message hash.
import test from "node:test";
import assert from "node:assert/strict";
import { handoffRegistry } from "./helpers/handoffRegistry.js";
import { createBudgetMeter } from "../lib/agents/budget.js";
import { agentMessageHash, canonicalAgentMessage, validateAgentMessage } from "../lib/agentMessages.js";

// Loaded leniently so the red run reports each missing behavior separately rather than one module error.
const handoff = await import("../lib/agents/handoff.js").catch(() => ({}));
const { MAX_HANDOFF_DEPTH, authorizeHandoff, initiatorMayUse, hopTimeoutMs, budgetDecision, createHandoffs } = handoff;
const SERVICE = Object.freeze({ type: "system", id: "agent-workflow", clinicId: "north", role: "service" });
const VET = Object.freeze({ type: "staff", id: "vet-1", clinicId: "north", role: "veterinarian" });
const DESK = Object.freeze({ type: "staff", id: "desk-1", clinicId: "north", role: "staff" });
const at = (caller, chain, depth, initiator = SERVICE) => ({ caller, chain, depth, initiator, runId: "run-1" });

test("56 unit AC1: only a callee listed in the caller's registry definition is authorized", (t) => {
  const registry = handoffRegistry(t);
  const ok = authorizeHandoff({ registry, envelope: at("visit-summary", ["workflow", "visit-summary"], 1), callee: "bill-draft", clinicId: "north" });
  assert.deepEqual(ok, { ok: true, depth: 2 });
  for (const [envelope, callee, reason] of [
    [at("visit-summary", ["workflow", "visit-summary"], 1), "owner-reminder", "pair_not_allowed"],
    [at("owner-reminder", ["workflow", "owner-reminder"], 1), "visit-summary", "pair_not_allowed"],
    [at("visit-summary", ["workflow", "visit-summary"], 1), "no-such-agent", "unknown_agent"],
    [at("no-such-agent", ["workflow", "no-such-agent"], 1), "bill-draft", "unknown_agent"],
    [at("visit-summary", ["workflow", "visit-summary"], 1), "visit-summary", "cycle"],
  ]) assert.deepEqual(authorizeHandoff({ registry, envelope, callee, clinicId: "north" }), { ok: false, reason }, `${envelope.caller} -> ${callee}`);
  // The route/worker starts depth-1 hops to any registered agent the initiator may use, but never deeper.
  assert.deepEqual(authorizeHandoff({ registry, envelope: at("workflow", ["workflow"], 0), callee: "owner-reminder", clinicId: "north" }), { ok: true, depth: 1 });
  assert.equal(handoff.ROOT_CALLERS.includes("ask-rx"), true);
});

test("56 unit AC2: depth 0/1/2 pass, depth 3 is refused, and any cycle is refused even when every pair is allowed", (t) => {
  const registry = handoffRegistry(t);
  assert.equal(MAX_HANDOFF_DEPTH, 2);
  assert.equal(authorizeHandoff({ registry, envelope: at("workflow", ["workflow"], 0), callee: "visit-summary" }).depth, 1);
  assert.equal(authorizeHandoff({ registry, envelope: at("visit-summary", ["workflow", "visit-summary"], 1), callee: "bill-draft" }).depth, 2);
  assert.deepEqual(authorizeHandoff({ registry, envelope: at("bill-draft", ["workflow", "visit-summary", "bill-draft"], 2), callee: "triage" }), { ok: false, reason: "depth_exceeded" });
  // A -> B -> A: both pairs are allowed (visit-summary <-> bill-draft), the chain still refuses the return hop.
  assert.deepEqual(authorizeHandoff({ registry, envelope: at("bill-draft", ["workflow", "visit-summary", "bill-draft"], 2), callee: "visit-summary" }), { ok: false, reason: "cycle" });
  for (const depth of [-1, 1.5, 3, "1", null]) {
    assert.deepEqual(authorizeHandoff({ registry, envelope: at("visit-summary", ["workflow", "visit-summary"], depth), callee: "bill-draft" }), { ok: false, reason: "invalid" }, String(depth));
  }
  assert.deepEqual(authorizeHandoff({ registry, envelope: at("visit-summary", ["workflow"], 1), callee: "bill-draft" }), { ok: false, reason: "invalid" }, "chain must end at the caller");
});

test("56 unit AC4: a callee never runs with more permission than the original initiator", (t) => {
  const registry = handoffRegistry(t);
  const rx = registry.get("rx-recommendation");
  const summary = registry.get("visit-summary");
  assert.equal(initiatorMayUse(VET, rx, { clinicId: "north" }), true);
  assert.equal(initiatorMayUse(DESK, rx, { clinicId: "north" }), false);
  assert.equal(initiatorMayUse(SERVICE, rx, { clinicId: "north" }), false, "the workflow service may not reach the vet-only Rx agent");
  assert.equal(initiatorMayUse(SERVICE, summary, { clinicId: "north" }), true, "event-triggered agents serve the workflow");
  assert.equal(initiatorMayUse({ type: "anonymous", id: null, clinicId: null, role: null }, rx, { clinicId: null }), true, "local development only");
  assert.equal(initiatorMayUse({ type: "anonymous", id: null, clinicId: null, role: null }, rx, { clinicId: "north" }), false);
  assert.equal(initiatorMayUse(undefined, summary, {}), false);
  assert.equal(initiatorMayUse({ ...VET, clinicId: "south" }, rx, { clinicId: "north" }), false);
  // Allowed pair, but the service-initiated chain cannot gain the veterinarian-only callee.
  assert.deepEqual(authorizeHandoff({ registry, envelope: at("visit-summary", ["workflow", "visit-summary"], 1), callee: "rx-recommendation", clinicId: "north" }), { ok: false, reason: "initiator_not_permitted" });
  assert.deepEqual(authorizeHandoff({ registry, envelope: at("visit-summary", ["workflow", "visit-summary"], 1, { ...SERVICE, clinicId: "south" }), callee: "bill-draft", clinicId: "north" }), { ok: false, reason: "clinic_mismatch" });
});

for (const [label, clinicEvidence] of [
  ["absent", {}], ["null", { clinicId: null }], ["empty", { clinicId: "" }],
  ["malformed", { clinicId: "north/south" }], ["non-string", { clinicId: 123 }], ["foreign", { clinicId: "south" }],
]) {
  test(`255 unit AC1/AC3: configured clinic rejects ${label} staff clinic identity`, (t) => {
    const registry = handoffRegistry(t);
    const initiator = { type: "staff", id: "vet-1", role: "veterinarian", ...clinicEvidence };
    const callee = "rx-recommendation";
    const clinicId = "north";
    assert.deepEqual(authorizeHandoff({ registry, envelope: at("ask-rx", ["ask-rx"], 0, initiator), callee, clinicId }),
      { ok: false, reason: "clinic_mismatch" });
    assert.equal(initiatorMayUse(initiator, registry.get(callee), { clinicId }), false);
  });
}

test("255 unit AC2/AC3: same-clinic staff and event service qualify, with unbound local support", (t) => {
  const registry = handoffRegistry(t);
  const decide = (caller, callee, initiator, clinicId) =>
    authorizeHandoff({ registry, envelope: at(caller, [caller], 0, initiator), callee, clinicId });
  assert.deepEqual(decide("ask-rx", "rx-recommendation", VET, "north"), { ok: true, depth: 1 });
  assert.deepEqual(decide("workflow", "visit-summary", SERVICE, "north"), { ok: true, depth: 1 });
  assert.deepEqual(decide("workflow", "visit-summary", { ...SERVICE, role: null }, "north"),
    { ok: false, reason: "initiator_not_permitted" });
  assert.deepEqual(decide("workflow", "rx-recommendation", SERVICE, "north"), { ok: false, reason: "initiator_not_permitted" });
  assert.deepEqual(decide("workflow", "visit-summary", { ...SERVICE, clinicId: null }, "north"),
    { ok: false, reason: "clinic_mismatch" });
  assert.deepEqual(decide("ask-rx", "rx-recommendation", { type: "anonymous" }, null), { ok: true, depth: 1 });
});

test("56 unit AC4: envelopes are issued only by the engine, frozen, and carry the root initiator and run id to every hop", async (t) => {
  const registry = handoffRegistry(t);
  const audits = [];
  const messages = [];
  const store = {
    appendAuditEvent: async (event) => { audits.push(event); return event; },
    appendAgentMessage: async (message) => { const row = { ...message, messageId: `m-${messages.length + 1}` }; messages.push(row); return row; },
  };
  const engine = createHandoffs({ store, registry, executor: SERVICE, clinicId: "north" });
  const root = engine.root({ caller: "workflow", agentId: "visit-summary", runId: "run-1", conversationId: "c-1", initiator: SERVICE });
  assert.equal(Object.isFrozen(root), true);
  assert.equal(Object.isFrozen(root.chain), true);
  assert.throws(() => { root.depth = 0; }, TypeError);
  const seen = [];
  const run = async ({ agentId, envelope, handoff: next }) => {
    seen.push({ agentId, initiator: envelope.initiator, runId: envelope.runId, depth: envelope.depth });
    if (agentId === "visit-summary") return `summary + ${(await next("bill-draft", "nested request")).text}`;
    return "bill lines";
  };
  const result = await engine.hop(root, { callee: "visit-summary", content: "draft", run });
  assert.equal(result.text, "summary + bill lines");
  assert.deepEqual(seen.map((s) => [s.agentId, s.depth, s.initiator, s.runId]), [["visit-summary", 1, SERVICE, "run-1"], ["bill-draft", 2, SERVICE, "run-1"]]);
  assert.ok(messages.every((m) => m.initiator === root.initiator && m.runId === "run-1"), "the one frozen root snapshot (#56 review: a copy, not the caller's object)");
  assert.deepEqual(root.initiator, SERVICE);
  assert.equal(Object.isFrozen(root.initiator), true);
  assert.throws(() => { root.initiator.role = "veterinarian"; }, TypeError);
  assert.equal(root.initiator.role, "service", "the envelope identity is frozen and unchanged");
  // A forged copy (same fields, not engine-issued) cannot be used to restart the depth count.
  const forged = { ...root, depth: 0 };
  await assert.rejects(engine.hop(forged, { callee: "visit-summary", content: "x", run }), (error) => error.code === "HANDOFF_REFUSED" && error.reason === "invalid");
  assert.equal(audits.at(-1).action, "agent.handoff_refused");
  assert.equal(audits.at(-1).metadata.reason, "invalid");
  assert.throws(() => engine.root({ caller: "visit-summary", agentId: "bill-draft", runId: "run-1", conversationId: "c-1", initiator: SERVICE }), /root caller/);
  assert.throws(() => engine.root({ caller: "workflow", agentId: "visit-summary", runId: "run-1", conversationId: "c-1" }), /initiator/);
});

test("56 unit AC5: per-hop timeout is the callee's own limit capped by the run deadline; an exhausted run refuses", (t) => {
  const registry = handoffRegistry(t);
  const rx = registry.get("rx-recommendation"); // 180 s
  const summary = registry.get("visit-summary"); // 120 s
  assert.equal(hopTimeoutMs({ definition: rx, deadline: 1_000_000, now: 0 }), 180_000);
  assert.equal(hopTimeoutMs({ definition: summary, deadline: 50_000, now: 0 }), 50_000);
  assert.equal(hopTimeoutMs({ definition: { timeoutMs: null }, deadline: Infinity, now: 0 }), 120_000, "specialist default");
  assert.equal(hopTimeoutMs({ definition: summary, deadline: 10, now: 10 }), 0);
  const meter = createBudgetMeter({ maxToolCalls: 1, maxTokens: 100, maxCostUsd: null });
  assert.deepEqual(budgetDecision({ meter, deadline: 100, now: 0 }), { ok: true });
  assert.deepEqual(budgetDecision({ meter, deadline: 100, now: 100 }), { ok: false, reason: "budget_exhausted" });
  meter.observe({ type: "message_end", message: { role: "assistant", usage: { totalTokens: 101 } } });
  assert.deepEqual(budgetDecision({ meter, deadline: 100, now: 0 }), { ok: false, reason: "budget_exhausted" });
});

test("56 unit AC3: hop fields are validated and hashed, while legacy rows hash exactly as before", () => {
  const base = { conversationId: "c-1", runId: "run-1", fromAgent: "workflow", toAgent: "visit-summary", kind: "request", content: "x", initiator: SERVICE };
  assert.deepEqual(validateAgentMessage(base), { ...base, runId: "run-1", initiator: SERVICE, parentMessageId: null, depth: null });
  assert.equal(validateAgentMessage({ ...base, depth: 1 }).depth, 1);
  assert.equal(validateAgentMessage({ ...base, depth: 2, parentMessageId: "m-1" }).parentMessageId, "m-1");
  for (const bad of [{ depth: 0 }, { depth: 3 }, { depth: 1.5 }, { depth: "1" }, { parentMessageId: "m-1" }, { depth: 2 }, { depth: 1, parentMessageId: "bad id!" }]) {
    assert.throws(() => validateAgentMessage({ ...base, ...bad }), /agent message hop/i, JSON.stringify(bad));
  }
  const legacy = { messageId: "m-1", conversationId: "c-1", runId: null, fromAgent: "ask-rx", toAgent: "rx-recommendation", kind: "request", content: "x", initiator: VET, createdAt: "2026-01-01T00:00:00.000Z", eventId: "e-1" };
  const pre56 = '{"content":"x","conversationId":"c-1","createdAt":"2026-01-01T00:00:00.000Z","eventId":"e-1","fromAgent":"ask-rx","initiator":{"clinicId":"north","id":"vet-1","role":"veterinarian","type":"staff"},"kind":"request","messageId":"m-1","runId":null,"toAgent":"rx-recommendation"}';
  assert.equal(canonicalAgentMessage(legacy), pre56);
  assert.equal(canonicalAgentMessage({ ...legacy, parentMessageId: null, depth: null }), pre56, "absent hop fields keep the legacy hash");
  const hopped = { ...legacy, parentMessageId: "m-0", depth: 2 };
  assert.notEqual(agentMessageHash("0".repeat(64), hopped), agentMessageHash("0".repeat(64), legacy));
  assert.notEqual(agentMessageHash("0".repeat(64), hopped), agentMessageHash("0".repeat(64), { ...hopped, depth: 1, parentMessageId: null }), "depth is covered by the hash");
});

test("254 unit AC1/AC2: changing the caller's identity leaves the root snapshot and refusal intact", async (t) => {
  const registry = handoffRegistry(t);
  const audits = [];
  const messages = [];
  const store = {
    appendAuditEvent: async (event) => { audits.push(event); return event; },
    appendAgentMessage: async (message) => { const row = { ...message, messageId: `m-${messages.length + 1}` }; messages.push(row); return row; },
  };
  const engine = createHandoffs({ store, registry, executor: SERVICE, clinicId: "north" });
  const original = { type: "staff", id: "desk-1", clinicId: "north", role: "staff", scopes: ["chat"] };
  const expected = { type: "staff", id: "desk-1", clinicId: "north", role: "staff" };
  const root = engine.root({ caller: "ask-rx", agentId: "rx-recommendation", runId: "run-1", conversationId: "c-1", initiator: original });
  original.role = "veterinarian";
  await assert.rejects(engine.hop(root, { callee: "rx-recommendation", content: "x", run: async () => "ran" }),
    (error) => error.reason === "initiator_not_permitted");
  assert.equal(messages.length, 0);
  assert.deepEqual(audits.map(({ initiator, runId }) => ({ initiator, runId })), [{ initiator: expected, runId: "run-1" }]);
  original.clinicId = "south";
  original.scopes.push("read");
  assert.notEqual(root.initiator, original);
  assert.equal(Object.isFrozen(root.initiator), true);
  assert.deepEqual(root.initiator, expected);
  assert.throws(() => engine.root({ caller: "workflow", agentId: "visit-summary", runId: "r", conversationId: "c", initiator: { type: "staff", id: "x", role: "staff", clinicId: "north", get evil() { return 1; } } }), /initiator/);
});

test("254 unit AC1/AC2: role, clinic and ID changes before the first hop and reuse across roots preserve each snapshot", async (t) => {
  const store = { appendAgentMessage: async (row) => ({ ...row, messageId: "m-1" }), appendAuditEvent: async () => {} };
  const engine = createHandoffs({ store, registry: handoffRegistry(t), executor: SERVICE, clinicId: "north" });
  const source = { ...VET, scopes: ["chat"] };
  const root = (runId) => engine.root({ caller: "ask-rx", agentId: "rx-recommendation", runId, conversationId: runId, initiator: source });
  const first = root("run-first");
  Object.assign(source, DESK);
  const second = root("run-second");
  source.clinicId = "south";
  source.id = "later";
  source.scopes.push("read");

  const run = async ({ envelope }) => {
    assert.equal(envelope.initiator, first.initiator);
    return "ran as the original veterinarian";
  };
  assert.equal((await engine.hop(first, { callee: "rx-recommendation", content: "x", run })).text, "ran as the original veterinarian");
  await assert.rejects(engine.hop(second, { callee: "rx-recommendation", content: "x", run }), { reason: "initiator_not_permitted" });
  assert.deepEqual(first.initiator, VET);
  assert.deepEqual(second.initiator, DESK);
  assert.ok(Object.isFrozen(first.initiator) && Object.isFrozen(second.initiator));
  assert.equal(Object.isFrozen(source.scopes), false);
});

test("254 unit AC1/AC2: incomplete principals and malformed claims cannot authorize a hop", async (t) => {
  const registry = handoffRegistry(t);
  const store = { appendAuditEvent: async () => {} };
  const engine = createHandoffs({ store, registry, executor: SERVICE, clinicId: "north" });
  const root = (initiator) => engine.root({ caller: "workflow", agentId: "visit-summary", runId: "run-claims", conversationId: "c-claims", initiator });
  for (const source of [undefined, {}, [], { ...VET, id: { value: "vet-1" } }, { ...VET, role: ["veterinarian"] },
    { ...VET, clinicId: "north/south" }, { ...VET, clientClaims: { role: "veterinarian" } }]) {
    assert.throws(() => root(source), /trusted initiator/);
  }

  const withoutId = { ...VET };
  delete withoutId.id;
  for (const [source, callee] of [[withoutId, "rx-recommendation"], [{ ...SERVICE, id: null }, "visit-summary"],
    [{ ...VET, role: undefined }, "rx-recommendation"], [{ ...VET, role: "unsupported" }, "rx-recommendation"]]) {
    const envelope = root(source);
    assert.equal(initiatorMayUse(envelope.initiator, registry.get(callee), { clinicId: "north" }), false);
    await assert.rejects(engine.hop(envelope, { callee, content: "x", run: async () => assert.fail("incomplete actor reached runner") }),
      { reason: "initiator_not_permitted" });
  }
});

test("56 review unit AC4: a clinic-bound engine fails closed for an initiator with no clinic identity or another clinic's", (t) => {
  const registry = handoffRegistry(t);
  const summary = registry.get("visit-summary");
  const rx = registry.get("rx-recommendation");
  const envelope = (initiator) => at("workflow", ["workflow"], 0, initiator);
  for (const initiator of [{ ...VET, clinicId: null }, { ...VET, clinicId: undefined }, { ...SERVICE, clinicId: null }, { ...VET, clinicId: "south" }, { ...SERVICE, clinicId: "" }]) {
    const label = JSON.stringify(initiator);
    assert.equal(initiatorMayUse(initiator, rx, { clinicId: "north" }), false, label);
    assert.equal(initiatorMayUse(initiator, summary, { clinicId: "north" }), false, label);
    assert.deepEqual(authorizeHandoff({ registry, envelope: envelope(initiator), callee: initiator.type === "staff" ? "rx-recommendation" : "visit-summary", clinicId: "north" }),
      { ok: false, reason: "clinic_mismatch" }, label);
  }
  // Unbound (local development) engines keep accepting initiators without a clinic.
  assert.equal(initiatorMayUse({ ...VET, clinicId: null }, rx, { clinicId: null }), true);
  assert.deepEqual(authorizeHandoff({ registry, envelope: envelope({ ...SERVICE, clinicId: null }), callee: "visit-summary", clinicId: null }), { ok: true, depth: 1 });
  assert.equal(initiatorMayUse(VET, rx, { clinicId: "north" }), true);
});
