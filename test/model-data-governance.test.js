import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { agentRegistry, readAgentInstructions } from "../lib/agents/registry.js";
import { SPECIALISTS } from "../lib/agents/specialists.js";
import { buildDraftRequest } from "../lib/agents/jobs.js";
import { runSpecialistModel } from "../lib/agents/specialistSession.js";
import { createVetTools, sessionToolNames } from "../lib/tools.js";
import { assertOperatingMode } from "../lib/startupChecks.js";

import { noCanaries, ownerContact, patient, privateFields, staffAndPrice, toolResult, visit } from "./helpers/model-data-governance.js";

const loadInventory = () => import("../lib/modelDataInventory.js");

function structured(result) {
  const line = result.content[0].text.split("\n").at(-2);
  return JSON.parse(line);
}

// Inspect all keys, including array elements. Scalar slots may never carry an unreviewed object.
function checkFields(value, shape, path) {
  if (value == null) return;
  if (shape === true) { assert.notEqual(typeof value, "object", path); return; }
  if (Array.isArray(value)) {
    assert.ok(Array.isArray(shape), path);
    for (const entry of value) checkFields(entry, shape[0], `${path}[]`);
    return;
  }
  assert.ok(shape && typeof value === "object" && !Array.isArray(shape), path);
  for (const [key, entry] of Object.entries(value)) {
    assert.ok(Object.hasOwn(shape, key), `undocumented field ${path}.${key}`);
    checkFields(entry, shape[key], `${path}.${key}`);
  }
}

const ready = {
  VET_MODE: "production", VET_CLINIC_ID: "north", VET_OIDC_ISSUER: "https://issuer.example.test",
  VET_OIDC_CLIENT_ID: "synthetic", VET_OIDC_REDIRECT_URI: "https://clinic.example.test/auth/callback",
  VET_STAFF_MEMBERS: JSON.stringify([{ sub: "oidc|vet", id: "synthetic-vet", role: "veterinarian" }]),
};
const confirmed = { VET_MODEL_PROVIDER_NO_TRAINING_CONFIRMED: "true", VET_MODEL_PROVIDER_MIN_RETENTION_CONFIRMED: "true" };

test("#193 unit AC1: contact patterns are masked and ordinary clinical quantities and dates remain", async () => {
  const { redactModelText } = await import("../lib/modelPrivacy.js");
  const clinical = "12.5 mg at 08:00 on 2026-12-28; weight 4.35 kg";
  const raw = `${clinical}. Call (202) 555-0142 ext 7 or +44 20 7946 0958. Email TEST+RX@EXAMPLE.TEST. Address 193 Canary Place. Fee $193.42.`;
  const masked = redactModelText(raw);
  assert.equal(masked, `${clinical}. Call [phone] or [phone]. Email [email]. Address [address]. Fee [price].`);
  assert.equal(redactModelText("Call 555-0142 or Dr Synthetic."), "Call [phone] or [staff].");
  assert.equal(redactModelText('{"amount":193.42,"assignedVeterinarian":"Taylor Synthetic"}'), '{"amount":"[price]","assignedVeterinarian":"[staff]"}');
});

test("#193 unit AC1: private keys are absent and owner names have explicit contexts", async () => {
  const { modelDataInventory } = await loadInventory();
  for (const contexts of Object.values(modelDataInventory)) {
    for (const [context, inventory] of Object.entries(contexts)) {
      const serialized = JSON.stringify(inventory);
      assert.doesNotMatch(serialized, /"(?:phone|email|address|staffId|performedBy|prescribedBy|assignedVeterinarian|amount|totalCost)":true/);
      if (context !== "chat") assert.doesNotMatch(serialized, /"ownerName":true/);
    }
  }
  assert.equal(modelDataInventory.clinic.chat.tools.find_patient.result.owner.name, true);
  assert.equal(modelDataInventory.clinic.chat.tools.find_patient.ambiguous.candidates[0].ownerFirstName, true);
  assert.equal(modelDataInventory.clinic.chat.tools.list_patients.result[0].ownerFirstName, undefined);
  for (const context of ["chat", "intake"]) assert.equal(modelDataInventory.clinic[context].tools.upsert_patient.result.owner, undefined);
  assert.equal(modelDataInventory["owner-reminder"].draft.prompts.request.input.ownerFirstName, true);
});

test("#193 unit AC1: frozen inventory covers each registered agent, context, instructions and tool", async () => {
  const { modelDataInventory } = await loadInventory();
  assert.deepEqual(Object.keys(modelDataInventory).sort(), [...agentRegistry.ids].sort());
  function checkFrozen(value) {
    assert.ok(Object.isFrozen(value));
    for (const child of Object.values(value)) if (child && typeof child === "object") checkFrozen(child);
  }
  checkFrozen(modelDataInventory);
  for (const agentId of agentRegistry.ids) {
    const agent = agentRegistry.get(agentId);
    const contexts = modelDataInventory[agentId];
    assert.deepEqual(Object.keys(contexts).sort(), agent.toolContexts && Object.keys(agent.toolContexts).length
      ? Object.keys(agent.toolContexts).sort() : ["draft"]);
    for (const [context, inventory] of Object.entries(contexts)) {
      assert.deepEqual(inventory.instructions, agent.instructionFiles);
      assert.deepEqual(Object.keys(inventory.tools).sort(), [...(agent.toolContexts?.[context] ?? [])].sort());
      assert.ok(Object.keys(inventory.prompts).length);
    }
  }
});

test("#193 unit AC1/AC3: field table and clinic notice agree with the inventory and deployment facts", async () => {
  const { renderModelDataInventory } = await loadInventory();
  const docs = await readFile(new URL("../docs/security/model-data-inventory.md", import.meta.url), "utf8");
  const table = docs.split("<!-- inventory:start -->\n")[1]?.split("\n<!-- inventory:end -->")[0];
  assert.equal(table, renderModelDataInventory());
  const notice = await readFile(new URL("../docs/communication/model-provider-privacy-note.md", import.meta.url), "utf8");
  for (const [label, fact] of Object.entries({
    "Provider and any upstream or fallback provider": "provider", "Processing region": "region",
    "Retention period and any exceptions": "retention", "Link to the applicable provider terms": "terms",
  })) {
    const row = notice.split("\n").find((line) => line.startsWith(`| ${label} | `));
    const value = row?.split("|")[2].trim();
    assert.ok(value, fact);
    if (value.startsWith("[owner to confirm:")) assert.equal(value, `[owner to confirm: ${fact}]`);
    else if (fact === "terms") assert.match(value, /https:\/\//);
  }
  assert.match(notice, /training/i);
  for (const flag of Object.keys(confirmed)) assert.ok(docs.includes(flag), flag);
});

test("#193 unit AC2: production requires explicit training and retention confirmation for every model configuration", () => {
  for (const models of [
    { VET_AGENT_PROVIDER: "openrouter", VET_AGENT_MODEL: "test/model" },
    { VET_AGENT_PROVIDER: "openai", VET_AGENT_MODEL: "test-model" },
    { VET_AGENT_PROVIDER: "another-provider", VET_AGENT_MODEL: "test-model" },
    { VET_AGENT_MODELS: "openrouter/test/model,openai/test-model,another-provider/test-model" },
  ]) {
    assert.throws(() => assertOperatingMode({ ...ready, ...models }), { variables: Object.keys(confirmed) });
    for (const key of Object.keys(confirmed)) {
      for (const value of ["false", "TRUE", ""]) {
        assert.throws(() => assertOperatingMode({ ...ready, ...models, ...confirmed, [key]: value }), { variables: [key] });
      }
    }
    assert.equal(assertOperatingMode({ ...ready, ...models, ...confirmed }), "production");
    assert.equal(assertOperatingMode({ ...models, VET_MODE: "development" }), "development");
  }
  assert.equal(assertOperatingMode(ready), "production", "production without a configured provider cannot make model calls");
});

test("#193 integration AC1: chat and intake never return local record fields from read or approval tools", async () => {
  const store = { listPatients: async () => [patient], findPatient: async () => patient, listVisits: async () => [visit] };
  const captured = [];
  for (const context of ["chat", "intake"]) {
    const tools = createVetTools(store, async (name) => ({ approved: true, record: name === "upsert_patient" ? patient : visit }), context);
    for (const name of sessionToolNames(context)) {
      const result = await toolResult(tools, name, name === "find_patient" ? { id: patient.id } : {});
      captured.push({ context, name, result });
    }
  }
  for (const { name, result } of captured) {
    noCanaries(result, { ...privateFields, ...ownerContact, ...staffAndPrice });
    if (name !== "find_patient") noCanaries(result, { ownerName: patient.owner.name, ownerFirstName: "Synthetic\"" });
    if (name.includes("visit")) assert.match(result.content[0].text, /Callback \[phone\] or \[email\]/);
  }
  const { modelDataInventory } = await loadInventory();
  for (const { context, name, result } of captured) {
    checkFields(structured(result), modelDataInventory.clinic[context].tools[name].result, `${context}.${name}`);
  }
});

test("#193 integration AC1: Ask Rx tools return a clinical projection and a generic hidden error", async () => {
  const store = { findPatient: async () => patient, listVisits: async () => [visit] };
  const opts = { consult: { patientId: patient.id, visitId: visit.id } };
  const tools = createVetTools(store, null, "rx", opts);
  for (const name of ["find_patient", "list_visits"]) {
    const result = await toolResult(tools, name);
    noCanaries(result, { ...privateFields, ...ownerContact, staffName: "Dr Synthetic", totalCost: 193.42, ownerName: "Synthetic Owner" });
    const { modelDataInventory } = await loadInventory();
    checkFields(structured(result), modelDataInventory["rx-recommendation"].rx.tools[name].result, `rx.${name}`);
  }
  const failing = createVetTools({ findPatient: async () => { throw new Error(privateFields.accessToken); } }, null, "rx", opts);
  const errorResult = await toolResult(failing, "find_patient");
  assert.match(errorResult.content[0].text, /no data was returned/);
  noCanaries(errorResult);
});

test("#193 integration AC1: specialist sessions receive inventoried draft data without local fields", async () => {
  const { modelDataInventory } = await loadInventory();
  for (const [agentId, specialist] of Object.entries(SPECIALISTS)) {
    for (const date of [visit.followUp.date, null]) {
      const input = specialist.prepare({
        patient, visit: { ...visit, followUp: { ...visit.followUp, date } },
        fees: [{ code: "EXAM", type: "vet-fee", description: "Exam", price: 193.42, ...privateFields }], specialties: ["Surgery"],
      }).input;
      const prompt = buildDraftRequest({ agentId, event: agentRegistry.get(agentId).triggers[0], patientId: patient.id, visitId: visit.id, input });
      const capture = [];
      await runSpecialistModel({ agentId, prompt }, { sessionFactory: async (id) => {
        capture.push(...(await readAgentInstructions(id)).map((entry) => entry.content));
        return { async prompt(message) { capture.push(message); }, subscribe() { return () => {}; }, dispose() {} };
      } });
      noCanaries(capture, { ...privateFields, ...ownerContact, price: 193.42, staffName: "Dr Synthetic" });
      const draft = modelDataInventory[agentId].draft.prompts;
      const shape = agentId === "owner-reminder" && !date ? draft.recheck : draft.request;
      checkFields(JSON.parse(capture.at(-1).split("\n").at(-2)), shape.input, `${agentId}.input`);
    }
  }
});

test("#193 integration AC1: a specialist refuses nested record data in a scalar field in a legacy record", () => {
  const input = SPECIALISTS["visit-summary"].prepare({ patient, visit: {
    ...visit, treatmentLog: [{ note: { ...privateFields } }, { note: "Examined paw" }],
  } }).input;
  const prompt = buildDraftRequest({ agentId: "visit-summary", event: "visit.closed", patientId: patient.id, visitId: visit.id, input });
  noCanaries(prompt);
  assert.match(prompt, /Examined paw/);
});
