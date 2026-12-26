// #89 END-TO-END through the normal HTTP entry points (real createApp from server.js, the real SQLite store):
//  - the bulk upload: POST /api/upload previews a name+owner row that matches two existing "Max" patients as refused
//    with "matches 2 existing patients; add id", so nothing is proposed or saved; a row naming another owner still
//    updates its single match after POST /api/upload/confirm;
//  - a chat turn: POST /api/chat runs the real find_patient session tool (a deterministic driver stands in for the
//    model), which gets the ambiguous candidate list, and the durable tool result discloses every candidate id.
// Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createSessionTools } from "../lib/tools.js";
import { WORKFLOW_ACTIONS, agentExecutor, createWorkflowAudit } from "../lib/workflowAudit.js";
import { browserFetch, createTempStore, issueSession, startTestApp } from "./helpers/app.js";

const ndjson = (text) => text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
const post = (body) => ({ method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify(body) });
const contact = { phone: "555-0100", email: "owner@example.test", address: "1 Test Lane" };
const PATIENTS = Object.freeze([
  { id: "p-0001", name: "Max", species: "dog", breed: "Beagle", weightKg: 20, owner: { name: "Ann Synthetic", ...contact } },
  { id: "p-0002", name: "Max", species: "rabbit", breed: "Lop", weightKg: 2, owner: { name: "Ann Synthetic", ...contact } },
  { id: "p-0003", name: "Max", species: "cat", breed: "Tabby", weightKg: 4, owner: { name: "Bob Example", ...contact } },
]);

async function upload(app, content) {
  const response = await app.fetch("/api/upload", post({ sessionId: app.sessionId, filename: "patients.csv", content }));
  assert.equal(response.status, 200);
  return ndjson(await response.text()).find((e) => e.type === "preview");
}

test("#89 e2e AC2/AC3.b/AC3.d: an upload row matching two Max patients of one owner is refused with the reason; nothing is proposed or saved", async (t) => {
  const app = await startTestApp({ patients: structuredClone(PATIENTS) });
  t.after(() => app.close());
  const before = await app.store.listPatients();
  const preview = await upload(app, "name,species,owner.name,breed\nMax,dog,Ann Synthetic,Basset\n");
  assert.deepEqual(preview.rejected, [{ row: 1, errors: ["matches 2 existing patients; add id"] }]);
  assert.deepEqual([preview.created, preview.updated, preview.patients], [0, 0, []], "nothing proposed");
  assert.equal(preview.pendingId, null, "nothing is left to confirm");
  assert.deepEqual(await app.store.listPatients(), before, "nothing saved");
});

test("#89 e2e AC2.a/AC3.c: a row naming the other owner updates its single match, and an id row is unaffected", async (t) => {
  const app = await startTestApp({ patients: structuredClone(PATIENTS) });
  t.after(() => app.close());
  const preview = await upload(app, "id,name,species,owner.name,breed\n,Max,cat,Bob Example,Siamese\np-0002,,,,Rex\n");
  assert.deepEqual(preview.rejected, []);
  assert.deepEqual(preview.patients.map(({ row, action }) => [row, action]), [[1, "updated"], [2, "updated"]]);
  const response = await app.fetch("/api/upload/confirm", post({ sessionId: app.sessionId, pendingId: preview.pendingId }));
  assert.equal(response.status, 200);
  const summary = ndjson(await response.text()).find((e) => e.type === "summary");
  assert.deepEqual([summary.created, summary.updated, summary.rejected], [0, 2, []]);
  const after = Object.fromEntries((await app.store.listPatients()).map((p) => [p.id, p.breed]));
  assert.deepEqual(after, { "p-0001": "Beagle", "p-0002": "Rex", "p-0003": "Siamese" });
});

test("#89 e2e AC1/AC3.a: an HTTP chat turn's find_patient gets redacted candidates for two Max patients, and every candidate is audited", async (t) => {
  const temp = await createTempStore({ patients: structuredClone(PATIENTS) });
  const executor = agentExecutor(null);
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor });
  const approvals = createApprovalGate({ store: temp.store, workflow, executor, timeoutMs: 5000 });
  const seen = [];
  // Deterministic stand-in for the model only: it calls the real session tools exactly as pi does.
  const getSession = async (sessionId, context, actor, run) => {
    const tools = createSessionTools({ store: temp.store, approvals, workflow, sessionId, context, actor, currentRun: () => run });
    const listeners = new Set();
    return {
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      async prompt() {
        for (const args of [{ name: "max" }, { name: "Max", ownerName: "Ann Synthetic" }, { name: "Max", ownerName: "Bob Example" }]) {
          const { content: [{ text }] } = await tools.find((tool) => tool.name === "find_patient").execute(`call-${seen.length}`, args);
          seen.push(JSON.parse(text.split("\n")[2]));
        }
        for (const listener of listeners) listener({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Which Max do you mean?" } });
      },
    };
  };
  const server = createApp({ dataStore: temp.store, approvals, workflow, getSession }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); server.close(); await temp.close(); });
  const fetch = browserFetch(`http://127.0.0.1:${server.address().port}`);
  const sessionId = await issueSession({ fetch });

  const response = await fetch("/api/chat", post({ sessionId, message: "How is Max doing?" }));
  assert.equal(response.status, 200);
  const lines = ndjson(await response.text());
  assert.equal(lines.at(-1).type, "done", JSON.stringify(lines));

  assert.deepEqual(seen[0], { ambiguous: true, candidates: [
    { id: "p-0001", species: "dog", breed: "Beagle", ownerFirstName: "Ann" },
    { id: "p-0002", species: "rabbit", breed: "Lop", ownerFirstName: "Ann" },
    { id: "p-0003", species: "cat", breed: "Tabby", ownerFirstName: "Bob" },
  ] });
  assert.deepEqual(seen[1].candidates.map((c) => c.id), ["p-0001", "p-0002"], "same name and owner is still ambiguous");
  assert.equal(seen[2].id, "p-0003", "a single match is the record");
  assert.doesNotMatch(JSON.stringify(seen), /Synthetic|555-0100|owner@example|Test Lane/);

  const results = (await temp.store.listAuditEvents({ limit: 1000 })).filter((e) => e.action === WORKFLOW_ACTIONS.toolResult);
  assert.deepEqual(results.map((e) => e.scope?.recordIds), [["p-0001", "p-0002", "p-0003"], ["p-0001", "p-0002"], ["p-0003"]]);
});
