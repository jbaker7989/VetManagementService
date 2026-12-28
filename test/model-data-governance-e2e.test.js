import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createApp } from "../server.js";
import { createVetTools } from "../lib/tools.js";
import { createRxAgent } from "../lib/rxAgent.js";
import { readAgentInstructions } from "../lib/agents/registry.js";
import { createDrugCatalog } from "../lib/rx/drugCatalog.js";
import { agentExecutor, createWorkflowAudit } from "../lib/workflowAudit.js";
import { createTempStore } from "./helpers/app.js";
import { call, clinicEnv, serve, signIn } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { noCanaries, ownerContact, patient, privateFields, staffAndPrice, toolResult, visit } from "./helpers/model-data-governance.js";

const asOf = "2026-12-17";
const catalog = createDrugCatalog({ catalog: { asOf, drugs: [] } });
const manifest = { catalogVersion: "2026-12", sources: { ecfr: { asOf } } };
const now = () => Date.parse(asOf);

async function recordSession(agentId, customTools, captured, reply) {
  const system = (await readAgentInstructions(agentId)).map(({ content }) => content);
  let listener;
  return {
    subscribe(fn) { listener = fn; return () => {}; },
    async prompt(prompt) {
      const results = [];
      for (const name of ["find_patient", "list_visits"]) {
        if (!customTools.some((tool) => tool.name === name)) continue;
        const args = name === "find_patient" ? { id: patient.id } : { patientId: patient.id };
        results.push(await toolResult(customTools, name, args));
      }
      captured.push({ system, prompt, results });
      listener({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: reply } });
    },
    dispose() {},
  };
}

test("#193 e2e AC1: real chat and Ask Rx routes keep local fields out of prompts and tool results", async (t) => {
  const temp = await createTempStore({ patients: [patient], visits: [visit] });
  t.after(() => temp.close());
  const oidc = await startOidcProvider({ subject: "oidc|vet" });
  t.after(() => oidc.close());
  const env = clinicEnv({ issuer: oidc.issuer, members: [{ sub: "oidc|vet", id: privateFields.staffId, role: "veterinarian" }] });
  env.VET_MODE = "development";
  const executor = agentExecutor("north");
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor });
  const chat = [];
  const rx = [];
  const intake = [];
  const server = await serve(createApp({
    dataStore: temp.store, env, now, workflow, allowLoopbackOIDCForTests: true,
    getSession: async (_id, context, _actor, run) => recordSession("clinic",
      createVetTools(temp.store, null, context, { workflow, currentRun: () => run }), context === "chat" ? chat : intake, "Synthetic chat response"),
    rxEnablement: { status: async () => ({ enabled: true }) }, rxCatalog: catalog, catalogManifest: manifest,
    rxAgent: createRxAgent({ store: temp.store, workflow, catalog, executor, now, clinicId: "north",
      sessionFactory: ({ customTools }) => recordSession("rx-recommendation", customTools, rx, JSON.stringify({
        catalogAsOf: asOf, species: "dog", noApprovedOption: true, noApprovedOptionReason: "No approved option",
        options: [], questions: [], rejectedCount: 0,
      })),
    }),
  }));
  t.after(() => server.close());
  const headers = { ...await signIn(server.base, oidc), "Content-Type": "application/json" };
  const post = (route, body) => call(server.base, route, { method: "POST", headers, body });
  const session = await post("/api/session", {});
  assert.equal(session.status, 200, session.body);
  const { sessionId } = JSON.parse(session.body);
  const chatted = await post("/api/chat", { sessionId, message: `Review the dog's visit. ${staffAndPrice.staffName} wrote: call ${ownerContact.phone}. Fee $193.42.` });
  assert.equal(chatted.status, 200, chatted.body);
  const events = chatted.body.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(events.filter(({ type }) => type === "text").map(({ delta }) => delta).join(""), "Synthetic chat response");
  const asked = await post(`/api/visits/${visit.id}/rx-consultations`, { sessionId, question: `What are the approved options? Send to ${ownerContact.email}.` });
  assert.equal(asked.status, 200, asked.body);
  const uploaded = await post("/api/upload", { sessionId, filename: "notes.txt", content: `New dog, spotty coat. Owner name: ${patient.owner.name}. Call ${ownerContact.phone}. ${ownerContact.email}.` });
  assert.equal(uploaded.status, 200, uploaded.body);
  assert.equal(chat.length, 1);
  assert.equal(rx.length, 1);
  assert.match(JSON.stringify(chat), /Sore paw/);
  assert.match(JSON.stringify(rx), /What are the approved options/);
  assert.equal(intake.length, 1);
  assert.match(chat[0].prompt, /\[staff\].*\[phone\].*\[price\]/);
  assert.match(rx[0].prompt, /\[email\]/);
  assert.match(intake[0].prompt, /\[phone\].*\[email\]/);
  assert.match(intake[0].prompt, /Owner name: \[owner\]/);
  noCanaries(intake, { ownerName: patient.owner.name });
  noCanaries([...chat, ...rx, ...intake], { ...privateFields, ...ownerContact, ...staffAndPrice });
  noCanaries(rx, { ...privateFields, ...ownerContact, totalCost: 193.42, ownerName: "Synthetic Owner", staffName: "Dr Synthetic" });
  assert.ok((await temp.store.listAgentMessages()).some((row) => row.initiator?.id === privateFields.staffId), "local audit still attributes the request");
});

test("#193 e2e AC2: production CLI refuses to start before accessing storage without confirmations", () => {
  const server = fileURLToPath(new URL("../server.js", import.meta.url));
  const failed = spawnSync(process.execPath, [server], {
    cwd: "/", timeout: 10000, encoding: "utf8", env: {
      PATH: process.env.PATH, DOTENV_CONFIG_PATH: "/dev/null",
      VET_MODE: "production", VET_CLINIC_ID: "north", VET_STORAGE: "postgres", VET_PG_SSL: "require",
      DATABASE_URL: "postgresql://synthetic@127.0.0.1:1/synthetic",
      VET_OIDC_ISSUER: "https://issuer.example.test", VET_OIDC_CLIENT_ID: "synthetic",
      VET_OIDC_REDIRECT_URI: "https://clinic.example.test/auth/callback",
      VET_STAFF_MEMBERS: JSON.stringify([{ sub: "oidc|vet", id: "synthetic-vet", role: "veterinarian" }]),
      VET_AGENT_MODELS: "openrouter/test/model,openai/test-model", VET_MODEL_PROVIDER_MIN_RETENTION_CONFIRMED: "false",
      PORT: "0", // If the guard is missing, stop before any database connection or listener.
    },
  });
  assert.ifError(failed.error);
  assert.equal(failed.status, 1);
  assert.doesNotMatch(failed.stdout, /running at/);
  assert.match(failed.stderr, /Production mode refuses to start/);
  assert.match(failed.stderr, /VET_MODEL_PROVIDER_NO_TRAINING_CONFIRMED/);
  assert.match(failed.stderr, /VET_MODEL_PROVIDER_MIN_RETENTION_CONFIRMED/);
  assert.doesNotMatch(failed.stderr, /127\.0\.0\.1|test-model/);
});
