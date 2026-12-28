import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { caseSchema, validateTranscript } from "../lib/eval/format.js";
import { createVetTools } from "../lib/tools.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createTempStore } from "./helpers/app.js";

const cases = new URL("../eval/cases/", import.meta.url);
const recordings = new URL("../eval/recordings/", import.meta.url);
const load = async (base, name) => JSON.parse(await readFile(new URL(name, base), "utf8"));

test("#193 integration: clinical evaluation fixtures separate private review data from model inputs", async () => {
  const { modelWriteSchemas } = await import("../lib/tools.js");
  const { reviewFieldsFor } = await import("../lib/eval/approver.js");
  const { mergeLocalProposalFields } = await import("../lib/localProposalFields.js");
  const tools = createVetTools({}, null, "chat");
  const files = (await readdir(cases)).filter((name) => name.endsWith(".json"));
  let reviewCount = 0;
  for (const file of files) {
    const golden = caseSchema.parse(await load(cases, file));
    const transcript = validateTranscript(golden, await load(recordings, file));
    for (const step of transcript.steps) {
      if (!step.tool) continue;
      assert.ok(tools.some(({ name }) => name === step.tool), `${file}: registered tool`);
      assert.ok(modelWriteSchemas[step.tool]?.safeParse(step.params).success ?? true, `${file}: safe tool parameters`);
    }
    for (const { turn, tool, targetId, fields } of golden.localReview ?? []) {
      reviewCount++;
      const step = transcript.steps.find((s) => s.tool === tool && s.turn === turn && (s.params.id ?? null) === targetId);
      assert.ok(step, `${file}: review matches a tool proposal`);
      assert.doesNotThrow(() => mergeLocalProposalFields(tool, step.params, fields), `${file}: local fields validate`);
      assert.deepEqual(reviewFieldsFor(golden, turn, tool, targetId), fields);
      assert.equal(reviewFieldsFor(golden, turn, tool, "other-visit"), undefined);
      const prompt = golden.turns[turn];
      for (const privateValue of [fields.owner?.phone, fields.owner?.name, fields.assignedVeterinarian, ...(fields.performedBy ?? [])]) {
        if (privateValue) assert.ok(!prompt.includes(privateValue), `${file}: local value in staff prompt`);
      }
      assert.doesNotMatch(prompt, /"amount"/);
    }
  }
  assert.ok(reviewCount >= 14, "legacy clinical fixtures still exercise private staff entry");
});

test("#193 integration: the scripted reviewer applies trusted fixture prices after the model's visit proposal", async (t) => {
  const { reviewFieldsFor, scriptedApprover, staff } = await import("../lib/eval/approver.js");
  const golden = caseSchema.parse(await load(cases, "billing-followup-charge.json"));
  const temp = await createTempStore(golden.seed);
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 2000 });
  const sessionId = "synthetic-eval-review";
  const approver = scriptedApprover(gate, temp.store, sessionId, (tool, targetId) => reviewFieldsFor(golden, 0, tool, targetId));
  t.after(async () => { await approver.stop(); await gate.cancelAll(); await temp.close(); });
  const outcome = await gate.propose(sessionId, "upsert_visit", { id: "v-0001" }, "chat", staff, { localEntry: true });
  assert.equal(outcome.approved, true);
  assert.equal(outcome.record.totalCost, 55);
  assert.equal(await approver.stop(), 1);
});
