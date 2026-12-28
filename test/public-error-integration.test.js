// #87 integration: a store that fails with raw driver text (a path and SQLITE_IOERR) reaches staff, the model and the
// upload summary only as fixed text, through the real HTTP routes, approval gate and intake commit. The detail goes to
// the operator log with a closed reason code and reviewed metadata.
import test from "node:test";
import assert from "node:assert/strict";
import { startTestApp, createTempStore } from "./helpers/app.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createPendingStore } from "../lib/pendingStore.js";
import { commitIntake, planIntake } from "../lib/intake.js";
import { createSessionTools } from "../lib/tools.js";
import { StorageError } from "../lib/storage/errors.js";

const IOERR = "SQLITE_IOERR: /var/lib/vetscribe/clinic.db disk I/O error";
const ioError = () => new Error(IOERR);
const LEAK = /SQLITE_IOERR|\/var\/lib|clinic\.db/;
const headers = { "Content-Type": "application/json", "X-Requested-With": "vet-agent" };

async function ndjson(app, route, body) {
  const response = await app.fetch(route, { method: "POST", headers, body: JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, text, events: text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) };
}

// Captures what lib/log.js logError writes (console.error) for the duration of fn.
async function capturingLog(t, fn) {
  const lines = [];
  const original = console.error;
  console.error = (...args) => lines.push(args.join(" "));
  t.after(() => { console.error = original; });
  try { return { result: await fn(), lines }; } finally { console.error = original; }
}

test("integration AC2/AC3: chat NDJSON error is generic and the log carries the reason code", async (t) => {
  const app = await startTestApp({ onPrompt: async () => { throw ioError(); } });
  t.after(() => app.close());
  const { result, lines } = await capturingLog(t, () => ndjson(app, "/api/chat", { sessionId: app.sessionId, message: "hello" }));
  const error = result.events.find((event) => event.type === "error");
  assert.ok(error, result.text);
  assert.equal(error.message, "The assistant could not finish this request. Try again.");
  assert.doesNotMatch(result.text, LEAK);
  assert.ok(lines.some((line) => /agent turn failed: hidden from client \(io_error\)/.test(line)), lines.join("\n"));
});

test("integration AC2/AC3: upload NDJSON error is generic when saving the pending intake fails", async (t) => {
  const pending = createPendingStore();
  const app = await startTestApp({ pendingIntakes: { ...pending, add: async () => { throw ioError(); } } });
  t.after(() => app.close());
  const { result, lines } = await capturingLog(t, () => ndjson(app, "/api/upload", { sessionId: app.sessionId, filename: "rows.csv", content: "name,species\nMiso,cat\n" }));
  const error = result.events.find((event) => event.type === "error");
  assert.ok(error, result.text);
  assert.doesNotMatch(result.text, LEAK);
  assert.ok(lines.some((line) => /\(io_error\)/.test(line)), lines.join("\n"));
});

test("integration AC2/AC3: upload confirm NDJSON error is generic and logged with a reason code", async (t) => {
  const pending = createPendingStore();
  // The pending plan fails as it is read (a storage fault while the confirm commits).
  const broken = { get items() { throw ioError(); }, rejected: [] };
  const app = await startTestApp({ pendingIntakes: { ...pending, take: async () => broken } });
  t.after(() => app.close());
  const { result, lines } = await capturingLog(t, () => ndjson(app, "/api/upload/confirm", { sessionId: app.sessionId, pendingId: "p1" }));
  const error = result.events.find((event) => event.type === "error");
  assert.ok(error, result.text);
  assert.equal(error.message, "The upload could not be saved. Nothing more was changed; check the patient list and try again.");
  assert.doesNotMatch(result.text, LEAK);
  assert.ok(lines.some((line) => /upload confirm: hidden from client \(io_error\) class=Error correlationId=[a-f0-9-]{36}$/.test(line)), lines.join("\n"));
  assert.doesNotMatch(lines.join("\n"), LEAK);
});

test("integration AC2/AC3: the upload row summary shows a fixed reason for a store fault, and exposed errors still show", async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());
  const preview = await ndjson(app, "/api/upload", { sessionId: app.sessionId, filename: "rows.csv", content: "name,species\nMiso,cat\nPip,dog\n,cat\n" });
  const { pendingId } = preview.events.find((event) => event.type === "preview");
  let calls = 0;
  app.store.upsertPatient = async () => {
    calls += 1;
    if (calls === 1) throw ioError();
    throw new StorageError("Clinic storage unavailable");
  };
  const { result, lines } = await capturingLog(t, () => ndjson(app, "/api/upload/confirm", { sessionId: app.sessionId, pendingId }));
  const summary = result.events.find((event) => event.type === "summary");
  assert.ok(summary, result.text);
  const byRow = Object.fromEntries(summary.rejected.map(({ row, errors }) => [row, errors]));
  assert.deepEqual(byRow[1], ["this row could not be read"]);
  assert.deepEqual(byRow[2], ["Clinic storage unavailable"], "an exposed storage error keeps its value-free message");
  assert.match(byRow[3].join(" "), /name and species are required/, "zod validation messages still show");
  assert.doesNotMatch(result.text, LEAK);
  assert.ok(lines.some((line) => /upload row: hidden from client \(io_error\)/.test(line)), lines.join("\n"));
});

test("integration AC2/AC3: the approval tool result the model receives is generic; exposed errors still show", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  let fault = ioError();
  const gate = createApprovalGate({ store: { ...temp.store, upsertPatient: async () => { throw fault; } }, timeoutMs: 2000 });
  // The model-facing tool, bound to one chat session as lib/agentSession.js binds it.
  const upsert = createSessionTools({ store: temp.store, approvals: gate, sessionId: "s1", context: "chat" })
    .find((tool) => tool.name === "upsert_patient");
  const approveNext = async () => {
    const [action] = await waitForPending(gate, "s1");
    await gate.approve("s1", action.id).catch(() => {});
  };
  const modelText = (result) => result.content.map((part) => part.text).join("");

  const { result, lines } = await capturingLog(t, async () => {
    const pending = upsert.execute("call-1", { name: "Miso", species: "cat" });
    await approveNext();
    return pending;
  });
  assert.equal(modelText(result), "Change cancelled: saving failed: the clinic records could not be updated. Nothing was saved.");
  assert.doesNotMatch(JSON.stringify(result), LEAK);
  assert.ok(lines.some((line) => /approval apply: hidden from client \(io_error\)/.test(line)), lines.join("\n"));

  fault = new StorageError("Clinic storage could not commit the change", { code: "STORAGE_WRITE_FAILED" });
  const pending = upsert.execute("call-2", { name: "Pip", species: "dog" });
  await approveNext();
  assert.equal(modelText(await pending), "Change cancelled: saving failed: Clinic storage could not commit the change. Nothing was saved.");
  assert.deepEqual(await temp.store.listPatients(), []);
});

test("integration AC2: commitIntake keeps zod validation text but hides other row errors", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const plan = await planIntake(temp.store, [{ name: "Miso", species: "cat" }, { name: "Pip", species: "dog" }]);
  const { z } = await import("zod");
  let call = 0;
  const store = {
    upsertPatient: async () => {
      call += 1;
      if (call === 1) z.object({ name: z.string().max(2) }).parse({ name: "Miso" });
      throw ioError();
    },
  };
  const lines = [];
  const summary = await commitIntake(store, plan, { source: "upload-confirm" }, { log: (line) => lines.push(line) });
  assert.equal(summary.rejected.length, 2);
  assert.match(summary.rejected[0].errors[0], /^name: /);
  assert.deepEqual(summary.rejected[1].errors, ["this row could not be read"]);
  assert.doesNotMatch(JSON.stringify(summary), LEAK);
  assert.equal(lines.length, 1, "only the hidden error is logged");
  assert.match(lines[0], /^upload row: hidden from client \(io_error\)/);
});

async function waitForPending(gate, sessionId) {
  for (let i = 0; i < 200; i += 1) {
    const list = await gate.list(sessionId);
    if (list.length) return list;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("no pending action");
}

// --- #87 follow-up: deliberate, value-free store errors show again (fixed text, or only the id the caller sent) ---

test("unit follow-up: the store's fixed-text and id-only errors are exposed; a cost line that quotes item text is not", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "Miso", species: "cat" }] });
  t.after(() => temp.close());
  const { publicMessage } = await import("../lib/publicError.js");
  const shown = async (write) => { try { await write(); } catch (err) { return publicMessage(err, "HIDDEN"); } throw new Error("expected a refusal"); };
  assert.equal(await shown(() => temp.store.upsertPatient({ id: "p-missing", name: "Ghost" })), "No patient with id p-missing");
  assert.equal(await shown(() => temp.store.upsertVisit({ id: "v-missing", reason: "check" })), "No visit with id v-missing");
  const negative = [{ item: "Exam", type: "service", amount: 10 }, { item: "Goodwill", type: "discount", amount: -500, reason: "loyal client" }];
  assert.equal(await shown(() => temp.store.upsertVisit({ patientId: "p-1", reason: "check", costs: negative })),
    "Bill total must be at least 0; credit balances are not allowed. Nothing was saved.");
  // A line problem quotes the caller's item text: it stays hidden at the store (tools and schemas word it before this).
  assert.equal(await shown(() => temp.store.upsertVisit({ patientId: "p-1", reason: "check", costs: [{ item: "Private note", type: "service", amount: 1.005 }] })), "HIDDEN");
});

test("integration follow-up: the model's approval result names the missing id and the bill-total rule", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "Miso", species: "cat" }] });
  t.after(() => temp.close());
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 2000 });
  const tools = createSessionTools({ store: temp.store, approvals: gate, sessionId: "s1", context: "chat" });
  const modelText = (result) => result.content.map((part) => part.text).join("");
  const approveNext = async () => {
    const [action] = await waitForPending(gate, "s1");
    await gate.approve("s1", action.id).catch(() => {});
  };

  const missing = tools.find((tool) => tool.name === "upsert_patient").execute("call-1", { id: "p-missing", name: "Ghost" });
  await approveNext();
  assert.equal(modelText(await missing), "Change cancelled: saving failed: No patient with id p-missing. Nothing was saved.");

  // The tools check costs before proposing, so the store's rule is reached through the gate itself.
  const negative = [{ item: "Exam", type: "service", amount: 10 }, { item: "Goodwill", type: "discount", amount: -500, reason: "loyal client" }];
  const waiting = gate.propose("s1", "upsert_visit", { patientId: "p-1", reason: "check", costs: negative });
  await approveNext();
  assert.deepEqual(await waiting, { approved: false, reason: "saving failed: Bill total must be at least 0; credit balances are not allowed. Nothing was saved." });
});

test("integration follow-up: an exposed store error reaches the chat NDJSON stream", async (t) => {
  const app = await startTestApp({ onPrompt: async ({ store }) => { await store.upsertPatient({ id: "p-missing", name: "Ghost" }); } });
  t.after(() => app.close());
  const { result, lines } = await capturingLog(t, () => ndjson(app, "/api/chat", { sessionId: app.sessionId, message: "rename p-missing" }));
  const error = result.events.find((event) => event.type === "error");
  assert.ok(error, result.text);
  assert.equal(error.message, "No patient with id p-missing");
  assert.ok(!lines.some((line) => /hidden from client/.test(line)), "a shown error is not logged as hidden");
});
