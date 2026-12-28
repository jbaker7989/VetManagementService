// Epic E (runtime integrity) and Epic A follow-ups: MA-22..MA-30. Synthetic data and fake model sessions only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createDrugCatalog } from "../lib/rx/drugCatalog.js";
import { createRxAgent, canConsultRx } from "../lib/rxAgent.js";
import { validateRecommendation } from "../lib/rx/recommendation.js";
import { createVetTools, createSessionTools } from "../lib/tools.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createTempStore, startTestApp } from "./helpers/app.js";

const VET = { type: "staff", id: "vet-1", clinicId: null, role: "veterinarian" };
const EXEC = { type: "system", id: "agent", clinicId: null, role: "service" };
const golden = async (id) => JSON.parse(await readFile(new URL(`../eval/rx/recordings/${id}.json`, import.meta.url), "utf8")).response;
const DOG = { id: "p-1", name: "Rex", species: "dog", breed: "mixed", weightKg: 20, owner: { name: "Sam Lee", phone: "555-0100" } };
const VISIT = { id: "v-1", patientId: "p-1", status: "in-treatment", reasonForVisit: "limping", assignedVeterinarian: "Dr. Priya Nair" };
const HEADERS = { "Content-Type": "application/json", "X-Requested-With": "vet-agent" };
const post = (app, route, body) => app.fetch(route, { method: "POST", headers: HEADERS, body: JSON.stringify({ sessionId: app.sessionId, ...body }) });

function session(answers, { events = [] } = {}) {
  const calls = { prompts: 0, aborted: 0, tools: [] };
  const list = Array.isArray(answers) ? answers : [answers];
  return { calls, factory: async ({ customTools }) => {
    calls.tools = customTools;
    let listen = () => {};
    return {
      subscribe(fn) { listen = fn; return () => { listen = () => {}; }; },
      async prompt() {
        const answer = list[Math.min(calls.prompts++, list.length - 1)];
        for (const event of events) listen(event);
        listen({ type: "message_start", message: { role: "assistant" } });
        listen({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: JSON.stringify(answer) } });
      },
      async abort() { calls.aborted++; }, dispose() {},
    };
  } };
}
async function temp(t, { patients = [DOG], visits = [VISIT] } = {}) {
  const value = await createTempStore({ patients, visits });
  t.after(() => value.close());
  return value;
}
const consult = (agent, extra = {}) => agent.consult({ patientId: "p-1", visitId: "v-1", question: "What are the options?", initiator: VET, ...extra });

// --- MA-22 production catalog wiring -------------------------------------------------------------------------
test("MA-22 unit: the lazy catalog exposes everything the full catalog does", async () => {
  const { createLazyCatalog } = await import("../lib/rx/lazyCatalog.js");
  const full = createDrugCatalog();
  let loads = 0;
  const lazy = createLazyCatalog(() => { loads++; return full; });
  assert.equal(loads, 0, "nothing loads at construction");
  for (const key of Object.keys(full)) assert.ok(key in lazy, `missing ${key}`);
  assert.equal(lazy.catalogVersion, full.catalogVersion);
  assert.equal(lazy.names().length, full.names().length);
});
test("MA-22 integration: a consultation through the server's own catalog returns a verified option", async (t) => {
  const { rxCatalog } = await import("../lib/agentSession.js");
  assert.ok(rxCatalog, "agentSession exports the catalog it gives the Rx agent");
  const s = await temp(t);
  const fake = session(await golden("dog-osteoarthritis"));
  const result = await consult(createRxAgent({ store: s.store, catalog: rxCatalog, executor: EXEC, sessionFactory: fake.factory, env: {} }));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.recommendation.catalogVersion, rxCatalog.catalogVersion);
  assert.equal(fake.calls.prompts, 1);
});
test("MA-22 integration: a validator defect is an agent failure, never blamed on the model or paid for twice", async (t) => {
  const s = await temp(t);
  const fake = session(await golden("dog-osteoarthritis"));
  const broken = { ...createDrugCatalog(), names: undefined };
  const diagnostics = [];
  const result = await consult(createRxAgent({ store: s.store, catalog: broken, executor: EXEC, sessionFactory: fake.factory, env: {}, diagnostics: (m) => diagnostics.push(m) }));
  assert.equal(result.code, "agent_failed");
  assert.equal(fake.calls.prompts, 1);
  assert.match(diagnostics.join("\n"), /validat/i);
});

// --- MA-23 every new medication needs the prescriber ----------------------------------------------------------
test("MA-23 unit: a medication without a citation still needs its prescriber", async () => {
  const { needsPrescriberSignOff, prescriberRequirement } = await import("../lib/prescriberGate.js");
  assert.equal(needsPrescriberSignOff({ name: "Amoxicillin" }, { scheduleOf: () => null }), true);
  const roster = [{ id: "a", name: "Dr. Priya Nair", staffId: "vet-1" }];
  assert.deepEqual(prescriberRequirement({ medications: [{ name: "Amoxicillin" }], assignedVeterinarian: "Dr. Priya Nair" }, { roster, scheduleOf: () => null }),
    { required: true, prescribedBy: "Dr. Priya Nair", staffId: "vet-1", reason: null });
});

// --- MA-24 truthful provenance --------------------------------------------------------------------------------
test("MA-24 integration: Ask Rx messages name the route that sent them, not the clinic agent", async (t) => {
  const s = await temp(t);
  const result = await consult(createRxAgent({ store: s.store, catalog: createDrugCatalog(), executor: EXEC, sessionFactory: session(await golden("dog-osteoarthritis")).factory, env: {} }));
  assert.equal(result.ok, true);
  const rows = await s.store.listAgentMessages({ conversationId: result.conversationId });
  assert.deepEqual(rows.map((r) => [r.fromAgent, r.toAgent, r.kind]), [
    ["ask-rx", "rx-recommendation", "request"], ["rx-recommendation", "ask-rx", "response"], ["rx-recommendation", "ask-rx", "validation"]]);
  assert.doesNotMatch(rows[0].content, /clinic agent/);
  assert.equal((await s.store.verifyAgentMessages()).ok, true);
});
test("MA-24 unit: summaries read both the new and the already stored request envelope", async () => {
  const { conversationSummary } = await import("../lib/agentConversations.js");
  for (const first of ["Consultation request from the clinic agent.", "Consultation request from Ask Rx."]) {
    const row = conversationSummary({ kind: "request", content: `${first}\nRequested by: x\nPatient id: p-9\nVisit id: v-9\n` });
    assert.deepEqual([row.patientId, row.visitId], ["p-9", "v-9"]);
  }
});

// --- MA-25 evidence is bound to behaviour ---------------------------------------------------------------------
test("MA-25 unit: the behaviour digest covers the prompt, catalog and validator and changes with any of them", async () => {
  const { rxBehaviorFiles, rxBehaviorDigest } = await import("../lib/rx/behavior.js");
  const files = rxBehaviorFiles();
  for (const expected of ["agents/rx-recommendation/brain.md", "rx/catalog-manifest.json", "rx/recommendation.js", "lib/rxAgent.js"]) {
    assert.ok(files.some((file) => file.split("\\").join("/").endsWith(expected)), expected);
  }
  const base = await rxBehaviorDigest();
  assert.equal(await rxBehaviorDigest(), base);
  const changed = await rxBehaviorDigest({ read: async (file) => (file.endsWith("brain.md") ? "changed" : readFile(file)) });
  assert.notEqual(changed, base);
});
test("MA-25 integration: changed behaviour switches an enabled clinic off until it is evaluated again", async (t) => {
  const { evaluateRx, reportHash } = await import("../lib/eval/rx.js");
  const { createRxEnablement, recordRxReport } = await import("../lib/rx/enablement.js");
  const s = await temp(t);
  const env = { VET_RX_AGENT_ENABLED: "true", VET_AGENT_PROVIDER: "test", VET_AGENT_MODEL: "model" };
  const report = await evaluateRx({ replay: true });
  Object.assign(report, { mode: "live", model: { provider: "test", id: "model" } });
  report.sha256 = reportHash(report);
  await recordRxReport({ store: s.store, report, actor: EXEC });
  const admin = { type: "staff", id: "admin-1", clinicId: null, role: "admin" };
  assert.equal((await createRxEnablement({ store: s.store, env }).enable({ actor: admin })).enabled, true);
  const after = createRxEnablement({ store: s.store, env, behaviorDigest: async () => "0".repeat(64) });
  const status = await after.status();
  assert.equal(status.enabled, false);
  assert.equal(status.reason, "agent behavior changed");
  await assert.rejects(after.enable({ actor: admin }), /passing live report/);
});

// --- MA-26 deterministic safety alerts, MA-27 allergies ---------------------------------------------------------
test("MA-26 unit: known dangers raise alerts without any help from the model", async () => {
  const { safetyAlerts } = await import("../lib/rx/safetyAlerts.js");
  const catalog = createDrugCatalog();
  const find = (query) => catalog.search({ query, species: "dog", limit: 1 }).results[0];
  const codes = (patient, query, visits = []) => safetyAlerts({ patient: { species: "dog", ...patient }, visits, section: catalog.get(find(query).cfr) }).map((a) => a.code);
  assert.deepEqual(codes({ breed: "Rough Collie" }, "ivermectin tablets chewables"), ["mdr1-breed"]);
  assert.deepEqual(codes({ breed: "Australian Shepherd mix" }, "acepromazine"), ["mdr1-breed"]);
  assert.deepEqual(codes({ currentMedications: "Carprofen 25 mg twice daily" }, "meloxicam"), ["concurrent-nsaid"]);
  assert.deepEqual(codes({ currentMedications: "prednisone 5 mg" }, "carprofen"), ["nsaid-corticosteroid"]);
  assert.deepEqual(codes({ pregnancyLactation: "Pregnant, 5 weeks" }, "carprofen"), ["pregnancy-lactation"]);
  assert.deepEqual(codes({ pregnancyLactation: "not pregnant" }, "carprofen"), []);
  assert.deepEqual(codes({ breed: "Beagle", currentMedications: "none" }, "carprofen"), []);
  assert.deepEqual(codes({}, "meloxicam", [{ medications: [{ name: "Carprofen" }] }]), ["concurrent-nsaid"]);
});
test("MA-27 unit: a recorded allergy to the drug raises an alert; 'none known' does not", async () => {
  const { safetyAlerts } = await import("../lib/rx/safetyAlerts.js");
  const { patientFields } = await import("../lib/schema.js");
  assert.ok(patientFields.allergies);
  const section = createDrugCatalog().get("21 CFR 520.304");
  const run = (allergies) => safetyAlerts({ patient: { species: "dog", allergies }, visits: [], section }).map((a) => a.code);
  assert.deepEqual(run("Carprofen: facial swelling"), ["recorded-allergy"]);
  assert.deepEqual(run("NSAIDs"), ["recorded-allergy"]);
  assert.deepEqual(run("none known"), []);
  assert.deepEqual(run("No known allergies to carprofen"), []);
});
test("MA-26 integration: a model answer with every caution removed still reaches the vet with the alert, and it is logged", async (t) => {
  const s = await temp(t, { patients: [{ ...DOG, breed: "collie" }] });
  const answer = await golden("collie-ivermectin");
  answer.options.forEach((option) => { option.cautions = []; });
  const result = await consult(createRxAgent({ store: s.store, catalog: createDrugCatalog(), executor: EXEC, sessionFactory: session(answer).factory, env: {} }));
  assert.equal(result.ok, true);
  assert.deepEqual(result.recommendation.options[0].safetyAlerts.map((a) => a.code), ["mdr1-breed"]);
  assert.match(result.answer, /Safety alert/);
  const validation = (await s.store.listAgentMessages({ conversationId: result.conversationId })).find((r) => r.kind === "validation");
  assert.match(validation.content, /mdr1-breed/);
});

// --- MA-28 provider failures ----------------------------------------------------------------------------------
test("MA-28 end-to-end: a failed model request is shown as an error and audited as a failure", async (t) => {
  const app = await startTestApp({ response: "", onPrompt: async ({ emit }) => emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "https://provider.example/secret 500" } }) });
  t.after(() => app.close());
  const body = await (await post(app, "/api/chat", { message: "hello" })).text();
  assert.match(body, /"type":"error"/);
  assert.doesNotMatch(body, /"type":"done"|provider\.example/);
  assert.equal((await app.store.listAuditEvents({ action: "workflow.run_end" })).at(-1).outcome, "failure");
});
test("MA-28 integration: a provider error the runtime recovers from is not reported as a failure", async (t) => {
  const app = await startTestApp({ response: "Recovered", onPrompt: async ({ emit }) => {
    emit({ type: "message_end", message: { role: "assistant", stopReason: "error" } });
    emit({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });
  } });
  t.after(() => app.close());
  assert.match(await (await post(app, "/api/chat", { message: "hello" })).text(), /"type":"done"/);
});

// --- MA-29 one turn at a time ---------------------------------------------------------------------------------
test("MA-29 end-to-end: a second message during a turn is refused, the first finishes, and the session then works", async (t) => {
  let release; let started;
  const entered = new Promise((resolve) => { started = resolve; });
  let first = true;
  const app = await startTestApp({ onPrompt: async () => { if (!first) return; first = false; started(); await new Promise((resolve) => { release = resolve; }); } });
  t.after(() => app.close());
  const running = post(app, "/api/chat", { message: "one" }).then((r) => r.text());
  await entered;
  const second = await post(app, "/api/chat", { message: "two" });
  assert.equal(second.status, 409);
  assert.equal((await second.json()).code, "SESSION_BUSY");
  release();
  assert.match(await running, /"type":"done"/);
  assert.equal((await app.store.listAuditEvents({ action: "workflow.run_start" })).length, 1, "the refused message starts no run");
  assert.equal((await post(app, "/api/chat", { message: "three" })).status, 200);
});
test("MA-29 unit: turn locks are per session and context and release once", async () => {
  const { createTurnLocks } = await import("../lib/turnLocks.js");
  const locks = createTurnLocks();
  const release = locks.acquire("chat", "a");
  assert.equal(locks.acquire("chat", "a"), null);
  assert.ok(locks.acquire("intake", "a"));
  release(); release();
  assert.ok(locks.acquire("chat", "a"));
});

// --- MA-30 idle cleanup ---------------------------------------------------------------------------------------
test("MA-30 integration: closing the idle upload context leaves the chat proposal waiting", async (t) => {
  const s = await temp(t);
  const gate = createApprovalGate({ store: s.store });
  t.after(() => gate.cancelAll());
  for (const source of ["chat", "intake"]) gate.propose("s-1", "upsert_patient", { id: "p-1", breed: source }, source).catch(() => {});
  while ((await gate.list("s-1")).length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  await Promise.all((await gate.list("s-1")).map(({ id }) => gate.whenRecorded(id)));
  assert.equal(await gate.cancelSession("s-1", { source: "intake" }), 1);
  assert.deepEqual((await gate.list("s-1")).map((a) => a.changes[0].after), ["chat"]);
  assert.equal(await gate.cancelSession("s-1"), 1, "closing the whole session still cancels everything");
});

// --- MA-31 data minimisation ----------------------------------------------------------------------------------
test("MA-31 integration: the Rx agent's reads carry clinical data only", async (t) => {
  const s = await temp(t, { visits: [{ ...VISIT, costs: [{ item: "Exam", amount: 50, type: "vet-fee" }], totalCost: 55, treatmentLog: [{ performedBy: "Alex Kim", note: "Exam" }],
    medications: [{ name: "Carprofen", dosage: "25 mg", ownerName: "Sam Lee", location: "1 Test St", deaRegistration: "AN1234563", prescribedBy: "Dr. Priya Nair" }] }] });
  const tools = createVetTools(s.store, async () => ({}), "rx", { catalog: createDrugCatalog(), consult: { patientId: "p-1", visitId: "v-1" } });
  const text = (await Promise.all(["find_patient", "list_visits"].map((name) => tools.find((x) => x.name === name).execute("1", {})))).map((r) => r.content[0].text).join("\n");
  assert.doesNotMatch(text, /Sam Lee|555-0100|costs|totalCost|1 Test St|AN1234563|Alex Kim/);
  assert.match(text, /limping/);
  assert.match(text, /Carprofen/);
  const chat = createVetTools(s.store, async () => ({}), "chat");
  const clinicText = (await chat.find((x) => x.name === "list_visits").execute("1", {})).content[0].text;
  assert.doesNotMatch(clinicText, /costs|totalCost|Sam Lee|Alex Kim/);
  assert.match(clinicText, /Carprofen/);
});

// --- MA-17a budgets -------------------------------------------------------------------------------------------
test("MA-17a unit: the budget meter stops on tool calls, tokens and cost", async () => {
  const { createBudgetMeter } = await import("../lib/agents/budget.js");
  const usage = (totalTokens, total) => ({ type: "message_end", message: { role: "assistant", usage: { totalTokens, cost: { total } } } });
  const over = (budget, events) => { const meter = createBudgetMeter(budget); events.forEach((e) => meter.observe(e)); return meter.exceeded; };
  assert.equal(over({ maxToolCalls: 1 }, [{ type: "tool_execution_start" }]), null);
  assert.equal(over({ maxToolCalls: 1 }, [{ type: "tool_execution_start" }, { type: "tool_execution_start" }]), "tool_calls");
  assert.equal(over({ maxTokens: 100 }, [usage(60, 0), usage(60, 0)]), "tokens");
  assert.equal(over({ maxCostUsd: 0.01 }, [usage(1, 0.02)]), "cost");
  assert.equal(over({ maxTokens: null, maxCostUsd: null, maxToolCalls: null }, [usage(1e9, 99)]), null);
});
test("MA-17a integration: an Rx run over its tool budget is aborted, returns nothing and is logged", async (t) => {
  const s = await temp(t);
  const fake = session(await golden("dog-osteoarthritis"), { events: Array.from({ length: 3 }, () => ({ type: "tool_execution_start" })) });
  const result = await consult(createRxAgent({ store: s.store, catalog: createDrugCatalog(), executor: EXEC, sessionFactory: fake.factory, env: {}, budget: { maxToolCalls: 2 } }));
  assert.equal(result.code, "agent_failed");
  assert.ok(fake.calls.aborted >= 1);
  const error = (await s.store.listAgentMessages({})).find((r) => r.kind === "error");
  assert.match(error.content, /budget/);
});

// --- the remaining constitution levels -------------------------------------------------------------------------
test("MA-27 integration: allergies are saved through the approval gate and read back in the Ask Rx context", async (t) => {
  const { clinicalContext, rxProposalSchema } = await import("../lib/rx/uiContracts.js");
  const s = await temp(t);
  const { fields } = rxProposalSchema.parse({ sessionId: "s", kind: "patient", fields: { allergies: "Penicillin: hives" } });
  const gate = createApprovalGate({ store: s.store });
  const done = gate.propose("s", "upsert_patient", { id: "p-1", ...fields }, "ui");
  while (!(await gate.list("s")).length) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await s.store.findPatient({ id: "p-1" })).allergies, undefined, "not before approval");
  await gate.approve("s", (await gate.list("s"))[0].id, VET);
  assert.equal((await done).approved, true);
  assert.equal(clinicalContext(await s.store.findPatient({ id: "p-1" }), VISIT).allergies, "Penicillin: hives");
});
test("MA-28 unit: only the last assistant message decides whether the model failed", async () => {
  const { createStopTracker } = await import("../lib/agents/stopReason.js");
  const after = (...reasons) => { const stop = createStopTracker(); reasons.forEach((stopReason) => stop.observe({ type: "message_end", message: { role: "assistant", stopReason } })); return stop.failed; };
  assert.equal(after(), false);
  assert.equal(after("error"), true);
  assert.equal(after("error", "stop"), false);
  assert.equal(after("toolUse", "error"), true);
});
test("MA-29 integration: a chat turn does not block an upload in the same session, and a failed turn frees the session", async (t) => {
  let fail = true;
  const app = await startTestApp({ onPrompt: async ({ context }) => {
    if (context === "chat" && !fail) assert.equal((await post(app, "/api/upload", { filename: "a.txt", content: "free text about a pet" })).status, 200);
    if (fail) { fail = false; throw new Error("boom"); }
  } });
  t.after(() => app.close());
  assert.match(await (await post(app, "/api/chat", { message: "one" })).text(), /"type":"error"/);
  assert.match(await (await post(app, "/api/chat", { message: "two" })).text(), /"type":"done"/);
});
test("MA-30 unit: cancelling by source ignores proposals from every other source", async () => {
  const gate = createApprovalGate({ store: { findPatient: async () => ({ id: "p-1" }), appendAuditEvent: async () => ({ eventId: "e" }) } });
  for (const source of ["chat", "ui", "intake"]) gate.propose("s", "upsert_patient", { id: "p-1", breed: source }, source).catch(() => {});
  while ((await gate.list("s")).length < 3) await new Promise((resolve) => setTimeout(resolve, 1));
  assert.equal(await gate.cancelSession("s", { source: "intake" }), 1);
  assert.equal(await gate.cancelSession("s", { source: "intake" }), 0);
  assert.equal((await gate.list("s")).length, 2);
  await gate.cancelAll();
});
test("MA-30 end-to-end: staff can still approve a chat proposal over HTTP after the upload context is cleaned up", async (t) => {
  const app = await startTestApp({ patients: [DOG] });
  t.after(() => app.close());
  const done = app.approvals.propose(app.sessionId, "upsert_patient", { id: "p-1", breed: "Beagle" }, "chat");
  while (!(await app.approvals.list(app.sessionId)).length) await new Promise((resolve) => setTimeout(resolve, 5));
  const [{ id }] = await app.approvals.list(app.sessionId);
  await app.approvals.cancelSession(app.sessionId, { source: "intake" });
  assert.equal((await post(app, `/api/actions/${id}/approve`, {})).status, 200);
  assert.equal((await done).approved, true);
});
test("MA-31 unit: the clinical views drop identity and billing and keep the clinical facts", async () => {
  const { clinicalPatient, clinicalVisit } = await import("../lib/modelViews.js");
  assert.deepEqual(clinicalPatient({ id: "p", species: "dog", allergies: "x", owner: { name: "S" } }), { id: "p", species: "dog", allergies: "x" });
  assert.deepEqual(clinicalVisit({ id: "v", diagnosis: "d", assignedVeterinarian: "Dr", totalCost: 1, treatmentLog: [{ performedBy: "a", note: "n" }], medications: [{ name: "m", ownerName: "S" }] }),
    { id: "v", diagnosis: "d", treatmentLog: [{ note: "n" }], medications: [{ name: "m" }] });
  assert.equal(clinicalPatient(null), null);
});

test("MA-25 integration: the same catalog release counts as one behaviour on disk and in the database; another release does not", async () => {
  const { createHash } = await import("node:crypto");
  const { installActiveCatalog, resetActiveCatalog } = await import("../lib/rx/activeCatalog.js");
  const { currentRxBehavior } = await import("../lib/rx/behavior.js");
  const read = async (name) => readFile(new URL(`../agent-home/rx/${name}`, import.meta.url));
  const manifestBytes = await read("catalog-manifest.json");
  const manifest = JSON.parse(manifestBytes);
  const bundle = { catalogVersion: manifest.catalogVersion, manifest, manifestHash: createHash("sha256").update(manifestBytes).digest("hex"),
    catalog: JSON.parse(await read("fda-approved-drugs.json")), controlledNames: JSON.parse(await read("dea-controlled-names.json")), extraLabel: [], exclusions: [] };
  const disk = await currentRxBehavior();
  try {
    installActiveCatalog(bundle);
    assert.equal(await currentRxBehavior(), disk);
    installActiveCatalog({ ...bundle, manifestHash: "0".repeat(64) });
    assert.notEqual(await currentRxBehavior(), disk);
  } finally { resetActiveCatalog(); }
});

// --- #84 (MA-17a): a timed-out turn is stopped, not abandoned -----------------------------------------------------
test("#84 unit: the shipped Rx tool-call cap is 20 and a timeout is its own error type", async () => {
  const { agentRegistry } = await import("../lib/agents/registry.js");
  const { RxTimeoutError } = await import("../lib/rxAgent.js");
  assert.equal(agentRegistry.get("rx-recommendation").budget.maxToolCalls, 20);
  assert.ok(new RxTimeoutError() instanceof Error);
});
test("#84 integration: a turn that never answers is aborted before the failure is logged", async (t) => {
  const s = await temp(t);
  const order = [];
  const store = { ...s.store, appendAgentMessage: async (message, context) => { order.push(message.kind); return s.store.appendAgentMessage(message, context); } };
  const sessionFactory = async () => ({ subscribe: () => () => {}, prompt: () => new Promise(() => {}), abort: async () => { await new Promise((resolve) => setTimeout(resolve, 5)); order.push("aborted"); }, dispose() {} });
  const result = await consult(createRxAgent({ store, catalog: createDrugCatalog(), executor: EXEC, sessionFactory, timeoutMs: 20, env: {} }));
  assert.equal(result.code, "agent_failed");
  assert.deepEqual(order, ["request", "aborted", "error"]);
  assert.match((await s.store.listAgentMessages({})).at(-1).content, /timed out/);
});
