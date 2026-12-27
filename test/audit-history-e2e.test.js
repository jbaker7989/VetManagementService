// #19 end-to-end: the normal staff entry point (real OIDC authorization-code sign-in, real HTTP socket,
// real SQLite datastore). Synthetic fixtures only.
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createSessionTools } from "../lib/tools.js";
import { WORKFLOW_ACTIONS, agentExecutor, createWorkflowAudit } from "../lib/workflowAudit.js";
import { parseCsv } from "../lib/csv.js";
import { createTempStore } from "./helpers/app.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { call, clinicEnv, serve, signIn } from "./helpers/audit-history.js";

const patients = (count) => Array.from({ length: count }, (_, i) => ({
  id: `p-${String(i + 1).padStart(4, "0")}`, name: `Synthetic Pet ${i + 1}`, species: "cat",
  owner: { name: `Owner ${i + 1}`, phone: `555-030-${String(i).padStart(4, "0")}`, email: `e2e${i + 1}@example.test`, address: `${i + 1} Synthetic Court` },
}));
const json = (response) => JSON.parse(response.body);
const SENSITIVE = ["e2e1@example.test", "e2e2@example.test", "555-030", "Synthetic Court", "555-999-0000", "=HYPERLINK"];

async function deployment(t, { clinicId = "north", subject, temp }) {
  const provider = await startOidcProvider({ subject });
  t.after(() => provider.close());
  const running = await serve(createApp({ dataStore: temp.store, env: clinicEnv({ clinicId, issuer: provider.issuer }), allowLoopbackOIDCForTests: true }));
  t.after(() => running.close());
  const headers = await signIn(running.base, provider);
  return { base: running.base, headers, get: (route, extra = {}) => call(running.base, route, { headers: { ...headers, ...extra } }) };
}

test("AUD-019 end-to-end: a signed-in admin searches, pages and exports linked history; each read is durably self-audited outside its snapshot", async (t) => {
  const temp = await createTempStore({ patients: patients(3) });
  t.after(() => temp.close());
  const admin = await deployment(t, { subject: "oidc|admin-1", temp });

  assert.equal((await admin.get("/api/patients")).status, 200);
  assert.equal((await admin.get("/api/patients/p-0002/contact")).status, 200);
  // A linked agent workflow commit (initiator, executor and reviewer kept separately; #17 adds causal links).
  const linked = await temp.store.mutatePatient({ id: "p-0002", owner: { phone: "555-999-0000" }, name: "=HYPERLINK(\"x\")" }, {
    source: "chat", runId: "run-e2e-1",
    actor: { type: "system", id: "agent", clinicId: "north", role: "service" },
    initiator: { type: "staff", id: "vet-1", clinicId: "north", role: "veterinarian" },
    reviewer: { type: "staff", id: "admin-1", clinicId: "north", role: "admin" },
  });

  // Page through the whole snapshot two events at a time.
  const first = await admin.get("/api/audit/history?limit=2", { "X-Clinic-Id": "south" });
  assert.equal(first.status, 200);
  assert.equal(first.headers["cache-control"], "no-store");
  let page = json(first);
  const watermark = page.page.upperWatermark;
  const seen = [...page.items];
  const pageEventCounts = [page.items.length];
  while (page.page.nextCursor) {
    const next = await admin.get(`/api/audit/history?limit=2&cursor=${encodeURIComponent(page.page.nextCursor)}`);
    assert.equal(next.status, 200);
    page = json(next);
    seen.push(...page.items);
    pageEventCounts.push(page.items.length);
  }
  assert.equal(page.page.complete, true);
  const sequences = seen.map((item) => item.sequence);
  assert.deepEqual(sequences, [...sequences].sort((a, b) => a - b), "deterministic ascending sequence order");
  assert.equal(new Set(sequences).size, sequences.length, "no event repeats across pages");
  assert.ok(sequences.every((sequence) => sequence <= watermark), "the snapshot excludes events written after its upper watermark");
  const stored = (await temp.store.listAuditEvents({ limit: 10000 })).filter((event) => event.sequence <= watermark);
  assert.deepEqual(sequences, stored.map((event) => event.sequence), "pages reconstruct exactly the stored snapshot");
  assert.ok(!seen.some((item) => item.action === "audit_history_read"), "self-audit events of this pagination are not part of its snapshot");
  const update = seen.find((item) => item.eventId === linked.event.eventId);
  assert.deepEqual([update.initiator.id, update.executor.id, update.reviewer.id], ["vet-1", "agent", "admin-1"]);
  const login = seen.find((item) => item.action === "staff_login");
  assert.deepEqual(login.executor, { attribution: "recorded", type: "staff", id: "admin-1", role: "admin" });
  assert.deepEqual(login.initiator, { attribution: "not_recorded" }, "absent links are explicit, never invented");

  // Every page read is durable, attributed to the verified admin and scoped to the events it disclosed.
  const selfAudit = (await temp.store.listAuditEvents({ afterSequence: watermark, limit: 10000 })).filter((event) => event.action === "audit_history_read");
  assert.equal(selfAudit.length, pageEventCounts.length);
  for (const [index, event] of selfAudit.entries()) {
    assert.deepEqual(event.actor, { type: "staff", id: "admin-1", clinicId: "north", role: "admin" });
    assert.equal(event.scope.count, pageEventCounts[index]);
    assert.equal(event.metadata.page.totalCount, watermark);
  }
  assert.deepEqual(selfAudit.flatMap((event) => event.scope.recordIds), seen.map((item) => item.eventId));

  // A new search sees the earlier self-audit; filters narrow by record, actor and outcome.
  const fresh = json(await admin.get("/api/audit/history?action=audit_history_read&limit=100"));
  assert.equal(fresh.items.length, selfAudit.length);
  const byRecord = json(await admin.get("/api/audit/history?recordId=p-0002&outcome=success"));
  assert.deepEqual(byRecord.items.map((item) => item.action).sort(), ["patient.update", "patient_contact_read", "patient_list_read"]);
  const byActor = json(await admin.get("/api/audit/history?actorId=vet-1"));
  assert.deepEqual(byActor.items.map((item) => item.eventId), [linked.event.eventId], "an initiator is searchable as an actor");
  const window = json(await admin.get(`/api/audit/history?from=${encodeURIComponent(linked.event.timestamp)}&to=${encodeURIComponent(linked.event.timestamp)}&action=patient.update`));
  assert.deepEqual(window.items.map((item) => item.eventId), [linked.event.eventId]);

  // Exports: JSON and CSV through the same signed-in session, each durably recorded before the bytes.
  const exportedJson = await admin.get("/api/audit/export?format=json&recordId=p-0002");
  assert.equal(exportedJson.status, 200);
  assert.match(exportedJson.headers["content-disposition"], /^attachment; filename="audit-export-north-0-\d+\.json"$/);
  const exportBody = json(exportedJson);
  assert.equal(exportBody.clinicId, "north");
  assert.equal(exportBody.complete, true);
  assert.equal(exportBody.count, exportBody.events.length);
  assert.ok(exportBody.events.some((item) => item.eventId === linked.event.eventId));
  const exportedCsv = await admin.get("/api/audit/export?format=csv&recordId=p-0002");
  assert.equal(exportedCsv.status, 200);
  const rows = parseCsv(exportedCsv.body);
  assert.equal(rows.length, exportBody.count, "CSV export has the same matching events (the JSON export's own event does not name p-0002)");
  assert.deepEqual(rows.map((row) => row.eventId), exportBody.events.map((item) => item.eventId));
  const updateRow = rows.find((row) => row.eventId === linked.event.eventId);
  assert.deepEqual([updateRow.initiatorId, updateRow.executorId, updateRow.reviewerId, updateRow.runId], ["vet-1", "agent", "admin-1", "run-e2e-1"]);
  for (const response of [first, exportedJson, exportedCsv]) for (const value of SENSITIVE) assert.ok(!response.body.includes(value), value);
  const exports = (await temp.store.listAuditEvents({ afterSequence: watermark, limit: 10000 })).filter((event) => event.action === "audit_history_export");
  assert.deepEqual(exports.map((event) => [event.actor.id, event.metadata.format, event.scope.count]), [
    ["admin-1", "json", exportBody.count], ["admin-1", "csv", rows.length],
  ]);
});

test("AUD-019 end-to-end: veterinarian sessions, cross-clinic cursors and tenant selectors are denied", async (t) => {
  const north = await createTempStore({ patients: patients(2) });
  const south = await createTempStore({ patients: patients(2) });
  t.after(async () => { await north.close(); await south.close(); });
  const southAdmin = await deployment(t, { clinicId: "south", subject: "oidc|admin-1", temp: south });
  const northAdmin = await deployment(t, { subject: "oidc|admin-1", temp: north });
  const northVet = await deployment(t, { subject: "oidc|vet-1", temp: north });

  for (const route of ["/api/audit/history", "/api/audit/export"]) {
    const denied = await northVet.get(route);
    assert.equal(denied.status, 403, `${route}: veterinarians are denied by default`);
    assert.deepEqual(json(denied), { error: "Audit permission required" });
  }

  const southPage = json(await southAdmin.get("/api/audit/history?limit=1"));
  assert.ok(southPage.page.nextCursor);
  const southIds = (await south.store.listAuditEvents()).map((event) => event.eventId);
  const replayed = await northAdmin.get(`/api/audit/history?limit=1&cursor=${encodeURIComponent(southPage.page.nextCursor)}`);
  assert.equal(replayed.status, 400, "a cursor from another clinic is refused");
  assert.deepEqual(Object.keys(json(replayed)), ["error"]);
  for (const query of ["clinicId=south", "clinic=south", "tenantId=south"]) assert.equal((await northAdmin.get(`/api/audit/history?${query}`)).status, 400, query);
  const spoofed = await northAdmin.get("/api/audit/history?limit=100", { "X-Clinic-Id": "south", "X-Vet-Actor": "admin-1" });
  assert.equal(spoofed.status, 200);
  const items = json(spoofed).items;
  // Every item is either bound north evidence or explicitly unbound pre-binding evidence of THIS volume.
  // With #25 the clinic guard opens the authority (running the one-time legacy migration) before the
  // marker is written, so storage.migrate legitimately carries no clinic. It is never relabelled north.
  const storedNorth = new Map((await north.store.listAuditEvents({ limit: 10000 })).map((event) => [event.eventId, event]));
  assert.ok(items.length > 0);
  for (const item of items) {
    const stored = storedNorth.get(item.eventId);
    assert.ok(stored, "every disclosed item is an event of the north volume");
    if (stored.clinicId === null) {
      assert.deepEqual([item.clinicId, item.clinicProvenance], [null, "unbound_legacy"], `${item.action}: null-clinic evidence is explicitly unbound`);
    } else {
      assert.deepEqual([stored.clinicId, item.clinicId, item.clinicProvenance], ["north", "north", "bound"], `${item.action}: bound evidence`);
    }
  }
  const unbound = items.filter((item) => item.clinicProvenance === "unbound_legacy");
  // #209: a seeded SQLite volume records the new database's zero-count storage.migrate and then the explicit import's.
  assert.deepEqual(unbound.map((item) => [item.action, item.executor.id]), [["storage.migrate", "storage-migration"], ["storage.migrate", "storage-migration"]], "only the pre-binding migrations are unbound");
  assert.ok(items.some((item) => item.action === "staff_login" && item.clinicProvenance === "bound"));
  assert.ok(!items.some((item) => item.clinicId === "south"));
  for (const id of southIds) assert.ok(!spoofed.body.includes(id), "no south event (including south's own unbound migration) is ever disclosed to north");
  const exported = await northAdmin.get("/api/audit/export?format=csv");
  for (const id of southIds) assert.ok(!exported.body.includes(id));

  const anonymous = await call(northAdmin.base, "/api/audit/history", { headers: { Origin: "https://clinic.test", "X-Requested-With": "vet-agent" } });
  assert.equal(anonymous.status, 401);

  const events = await north.store.listAuditEvents({ limit: 10000 });
  const vetDenials = events.filter((event) => ["audit_history_read", "audit_history_export"].includes(event.action) && event.outcome === "denied");
  assert.deepEqual(vetDenials.map((event) => [event.action, event.actor.id, event.actor.role, event.metadata.reason]), [
    ["audit_history_read", "vet-1", "veterinarian", "scope"], ["audit_history_export", "vet-1", "veterinarian", "scope"],
  ]);
  assert.ok(events.some((event) => event.action === "request_rejected" && event.actor.id === "admin-1" && event.metadata.status === 400), "refused cursor/selectors are recorded");
});

// Deterministic stand-in for the model only (no live LLM): it drives the REAL #17 session tools.
function scriptedSessions({ dataStore, approvals, workflow, script }) {
  return async (sessionId, context, actor, run) => {
    const listeners = new Set();
    const tools = createSessionTools({ store: dataStore, approvals, workflow, sessionId, context, actor, currentRun: () => run });
    const emit = (event) => { for (const listener of listeners) listener(event); };
    return {
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      async prompt() {
        for (const [toolCallId, name, args] of script.shift()) {
          emit({ type: "tool_execution_start", toolCallId, toolName: name, args });
          await tools.find((candidate) => candidate.name === name).execute(toolCallId, args);
          emit({ type: "tool_execution_end", toolCallId, toolName: name, isError: false });
        }
      },
    };
  };
}

test("AUD-019 end-to-end (+#17): an admin's HTTP chat run, proposal, approval and committed change are reconstructable through normal HTTP history", async (t) => {
  const temp = await createTempStore({ patients: patients(1) });
  t.after(() => temp.close());
  const executor = agentExecutor("north");
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor });
  const approvals = createApprovalGate({ store: temp.store, workflow, executor, timeoutMs: 5000 });
  const script = [[["call_find", "find_patient", { id: "p-0001" }], ["call_upsert", "upsert_patient", { id: "p-0001", name: "Approved Synthetic Cat" }]]];
  const provider = await startOidcProvider({ subject: "oidc|admin-1" });
  t.after(() => provider.close());
  const running = await serve(createApp({
    dataStore: temp.store, approvals, workflow, env: clinicEnv({ issuer: provider.issuer }), allowLoopbackOIDCForTests: true,
    getSession: scriptedSessions({ dataStore: temp.store, approvals, workflow, script }),
  }));
  t.after(() => running.close());
  const headers = await signIn(running.base, provider);
  const post = (route, body) => call(running.base, route, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body });
  const get = (route) => call(running.base, route, { headers });

  const { sessionId } = json(await post("/api/session", {}));
  // The turn's stream stays open while its proposal waits for a human decision.
  const chat = post("/api/chat", { sessionId, message: "rename the synthetic cat" });
  let pending;
  for (let i = 0; i < 500 && !pending; i++) {
    [pending] = json(await get(`/api/actions?sessionId=${sessionId}`));
    if (!pending) await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(pending, "the real tool wrapper queued a proposal");
  assert.equal((await post(`/api/actions/${pending.id}/approve`, { sessionId })).status, 200);
  const turnResult = await chat;
  assert.equal(turnResult.status, 200);
  assert.equal(JSON.parse(turnResult.body.trim().split("\n").at(-1)).type, "done");
  assert.equal((await temp.store.listPatients())[0].name, "Approved Synthetic Cat");

  // Reconstruct the run purely from the normal history API, paging the whole snapshot.
  const items = [];
  let page = json(await get("/api/audit/history?limit=100"));
  items.push(...page.items);
  while (page.page.nextCursor) {
    page = json(await get(`/api/audit/history?limit=100&cursor=${encodeURIComponent(page.page.nextCursor)}`));
    items.push(...page.items);
  }
  const runStart = items.find((item) => item.action === WORKFLOW_ACTIONS.runStart);
  assert.ok(runStart, "run start is visible in history");
  const run = items.filter((item) => item.runId === runStart.runId);
  const one = (action) => {
    const found = run.filter((item) => item.action === action);
    assert.equal(found.length, 1, `${action} appears once in the run: ${run.map((item) => item.action).join(",")}`);
    return found[0];
  };
  const admin = { attribution: "recorded", type: "staff", id: "admin-1", role: "admin" };
  const agent = { attribution: "recorded", type: "system", id: executor.id, role: "service" };
  assert.deepEqual([runStart.executor, runStart.initiator], [agent, admin], "run: agent executes for the signed-in initiator");
  const turn = items.find((item) => item.eventId === runStart.causationId);
  assert.equal(turn.action, "agent_turn", "the run is caused by the durable HTTP turn");
  assert.deepEqual(turn.executor, admin);
  const proposal = one(WORKFLOW_ACTIONS.proposal);
  const decision = one("approval_approve");
  const mutation = one("patient.update");
  const terminal = one(WORKFLOW_ACTIONS.proposalTerminal);
  const end = one(WORKFLOW_ACTIONS.runEnd);
  assert.ok(run.some((item) => item.action === WORKFLOW_ACTIONS.toolStart) && run.some((item) => item.action === WORKFLOW_ACTIONS.toolResult));
  assert.equal(decision.target.id, pending.id);
  assert.equal(proposal.target.id, pending.id);
  assert.deepEqual(decision.executor, admin, "the human decision is executed by the reviewer");
  assert.deepEqual([mutation.executor, mutation.reviewer], [agent, admin], "committed change: agent executor, admin reviewer, kept separate");
  assert.equal(mutation.causationId, decision.eventId, "the committed change is caused by the decision");
  assert.deepEqual(mutation.target, { type: "patient", id: "p-0001" });
  assert.equal(terminal.causationId, decision.eventId);
  assert.deepEqual([end.outcome, end.causationId], ["success", runStart.eventId]);
  const order = [runStart, proposal, decision, mutation, terminal].map((item) => item.sequence);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "history order follows the causal order");
  assert.ok(run.every((item) => item.clinicId === "north" && item.clinicProvenance === "bound" && item.provenance === "versioned"));

  // Record and actor filters reach the same linked evidence over HTTP.
  const byRecord = json(await get("/api/audit/history?recordId=p-0001&action=patient.update")).items;
  assert.deepEqual(byRecord.map((item) => [item.eventId, item.runId]), [[mutation.eventId, runStart.runId]]);
  const byAgent = json(await get(`/api/audit/history?actorId=${executor.id}&action=${WORKFLOW_ACTIONS.runStart}`)).items;
  assert.deepEqual(byAgent.map((item) => item.eventId), [runStart.eventId]);
  const exported = json(await get(`/api/audit/export?format=json&recordId=p-0001`));
  assert.ok(exported.events.some((item) => item.eventId === mutation.eventId && item.reviewer.id === "admin-1"));
  const bodies = JSON.stringify(items);
  for (const secret of ["Approved Synthetic Cat", "rename the synthetic cat", "e2e1@example.test", "555-030"]) assert.ok(!bodies.includes(secret), secret);
});
