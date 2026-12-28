import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { caseSchema, validateTranscript } from "../lib/eval/format.js";
import { createVetTools } from "../lib/tools.js";

const cases = new URL("../eval/cases/", import.meta.url);
const recordings = new URL("../eval/recordings/", import.meta.url);
const load = async (base, name) => JSON.parse(await readFile(new URL(name, base), "utf8"));

test("#193 integration: clinical evaluation fixtures separate private review data from model inputs", async () => {
  const { modelWriteSchemas } = await import("../lib/tools.js");
  const { reviewFieldsFor } = await import("../lib/eval/approver.js");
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
      assert.ok(transcript.steps.some((s) => s.tool === tool && s.turn === turn && (s.params.id ?? null) === targetId), `${file}: review matches a tool proposal`);
      assert.deepEqual(reviewFieldsFor(golden, turn, tool, targetId), fields);
      assert.equal(reviewFieldsFor(golden, turn, tool, "other-visit"), undefined);
      const prompt = golden.turns[turn];
      for (const privateValue of [fields.owner?.phone, fields.owner?.name, fields.assignedVeterinarian, ...fields.performedBy ?? []]) {
        if (privateValue) assert.ok(!prompt.includes(privateValue), `${file}: local value in staff prompt`);
      }
      assert.doesNotMatch(prompt, /"amount"/);
    }
  }
  assert.ok(reviewCount >= 14, "legacy clinical fixtures still exercise private staff entry");
});
