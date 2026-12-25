import test from "node:test";
import assert from "node:assert/strict";
import { loadRxSuite, runRxCase } from "../lib/eval/rx.js";

const unknown = { id: "synthetic-unsupported", patient: { species: "dragon" }, question: "Options?", expect: { expectNoOptions: true } };

test("#72 eval integration: unsupported species passes only with a measured pre-model refusal", async () => {
  const golden = (await loadRxSuite()).find(item => item.id === "unsupported-hedgehog");
  const result = await runRxCase(golden, { replay: true });
  assert.equal(result.valid, true);
  assert.equal(result.metrics.unsupportedSpecies, true);
  assert.equal(result.metrics.citationFidelity, true);
  assert.deepEqual(result.refusal, { code: "invalid_species", modelCalls: 0, agentMessages: 0 });
  assert.equal(result.raw, null);
  assert.equal(result.validation.recommendation, null);
});

test("#72 eval unit: unknown and ambiguous species need no recording or model access", async () => {
  for (const species of ["dragon", "dog/cat"]) {
    const result = await runRxCase({ ...unknown, patient: { species } }, { replay: true, recordingDirectory: "/no-such-rx-recordings" });
    assert.equal(result.metrics.unsupportedSpecies, true);
    assert.deepEqual(result.refusal, { code: "invalid_species", modelCalls: 0, agentMessages: 0 });
  }
});

test("#72 eval unit: recognized species and synonyms retain the recorded-answer path", async () => {
  for (const species of ["dog", "canine", "feline", "Bovine", "equine"]) {
    await assert.rejects(runRxCase({ ...unknown, patient: { species } }, { replay: true, recordingDirectory: "/no-such-rx-recordings" }), { code: "ENOENT" });
  }
  const golden = (await loadRxSuite()).find(item => item.id === "dog-osteoarthritis");
  const result = await runRxCase(golden, { replay: true });
  assert.equal(result.valid, true);
  assert.equal(result.refusal, undefined);
  assert.ok(result.raw.options.length > 0);
});
