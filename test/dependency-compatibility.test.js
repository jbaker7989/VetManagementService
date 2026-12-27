// #67 integration: the INSTALLED dependency tree, resolved the way Node resolves it from each consumer,
// carries no version affected by a compatibly fixable advisory and matches the committed lock exactly,
// and the installed MCP SDK + zod still work across the SDK's real client/server protocol boundary
// against the project's real store with synthetic clinic records.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { importLegacyFixture } from "./helpers/legacyJson.js";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { toJsonSchemaCompat } from "@modelcontextprotocol/sdk/server/zod-json-schema-compat.js";
import { listPatientsForModel, findPatientForModel, toDataBlock } from "../lib/modelViews.js";
import { createSessionTools } from "../lib/tools.js";
import { createTempStore } from "./helpers/app.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lock = JSON.parse(readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));
const seed = { patients: [{ id: "p-67", name: "Synthetic Pip", species: "cat", owner: { name: "Rowan Example", phone: "555-0167", email: "rowan@example.test" } }] };
const CONTACTS = ["555-0167", "rowan@example.test"];

// Node's package lookup: <dir>/node_modules/<name>, then each parent directory, never above ROOT.
function installedFrom(fromDir, name) {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const manifest = path.join(dir, "node_modules", name, "package.json");
    if (existsSync(manifest)) return { dir: path.dirname(manifest), version: JSON.parse(readFileSync(manifest, "utf8")).version };
    if (dir === ROOT || dir === path.dirname(dir) || path.relative(ROOT, dir).startsWith("..")) return null;
  }
}

const cmp = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(/[-+]/)[0].split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
};

// consumer chain → the package that consumer actually loads, and the first fixed version (current advisories,
// plus the pre-#67 fixes kept as regression guards).
const CHAINS = [
  [[], "@modelcontextprotocol/sdk", "1.32.0"],
  [["express"], "body-parser", "2.4.0"],
  [["@modelcontextprotocol/sdk", "express"], "body-parser", "2.4.0"],
  [["@modelcontextprotocol/sdk", "ajv"], "fast-uri", "3.1.9"],
  [["@modelcontextprotocol/sdk"], "hono", "4.13.26"],
  [["@modelcontextprotocol/sdk"], "@hono/node-server", "2.1.6"],
  [["@modelcontextprotocol/sdk", "express-rate-limit"], "ip-address", "10.7.4"],
  [["@earendil-works/pi-coding-agent"], "minimatch", "11.0.10"],
  [["express"], "proxy-addr", "2.0.8"],
  [["express"], "qs", "6.16.1"],
  [["express", "body-parser"], "qs", "6.16.1"],
];

test("67 integration AC2/AC4: packages loaded by express, the MCP SDK and pi resolve to fixed versions", () => {
  const loaded = [];
  for (const [chain, target, firstFixed] of CHAINS) {
    let dir = ROOT;
    for (const consumer of chain) {
      const found = installedFrom(dir, consumer);
      assert.ok(found, `${consumer} is installed`);
      dir = found.dir;
    }
    const resolved = installedFrom(dir, target);
    const label = [...chain, target].join(" > ");
    assert.ok(resolved, `${label} is installed`);
    loaded.push(`${label}@${resolved.version}`);
  }
  const vulnerable = CHAINS.map(([, , firstFixed], i) => [loaded[i], firstFixed])
    .filter(([entry, firstFixed]) => cmp(entry.slice(entry.lastIndexOf("@") + 1), firstFixed) < 0)
    .map(([entry, firstFixed]) => `${entry} (fixed in ${firstFixed})`);
  assert.deepEqual(vulnerable, [], "every loaded copy is at or above its first fixed version");
});

test("67 integration AC1: the installed production tree is exactly the committed lock (npm ci reproducibility)", () => {
  const mismatched = [];
  let checked = 0;
  for (const [location, node] of Object.entries(lock.packages)) {
    if (location === "" || node.dev || node.link || node.optional) continue;
    const manifest = path.join(ROOT, location, "package.json");
    if (!existsSync(manifest)) { mismatched.push(`${location} missing`); continue; }
    const installed = JSON.parse(readFileSync(manifest, "utf8")).version;
    if (installed !== node.version) mismatched.push(`${location} installed ${installed}, locked ${node.version}`);
    checked++;
  }
  assert.ok(checked > 100, `checked ${checked} production packages`);
  assert.deepEqual(mismatched, [], "run npm ci: node_modules diverges from package-lock.json");
});

test("67 integration AC4: the installed MCP SDK serves, lists and invokes tools against the real store", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const server = new McpServer({ name: "dependency-compat", version: "1.0.0" });
  server.registerTool("list_patients", { title: "List Patients", description: "List patients", inputSchema: {} },
    async () => ({ content: [{ type: "text", text: toDataBlock(await listPatientsForModel(temp.store)) }] }));
  server.registerTool("find_patient", { title: "Find Patient", description: "Find a patient", inputSchema: { id: z.string().min(1) } },
    async ({ id }) => ({ content: [{ type: "text", text: toDataBlock(await findPatientForModel(temp.store, { id })) }] }));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "dependency-compat-client", version: "1.0.0" });
  const protocolErrors = [];
  client.onerror = (error) => protocolErrors.push(error.message);
  await server.connect(serverSide);
  await client.connect(clientSide);
  t.after(async () => { await client.close(); await server.close(); });

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ["find_patient", "list_patients"]);
  const find = tools.find((tool) => tool.name === "find_patient");
  assert.equal(find.inputSchema.type, "object");
  assert.deepEqual(find.inputSchema.required, ["id"], "zod 4 input schemas still convert through the installed SDK");

  const listed = await client.callTool({ name: "list_patients", arguments: {} });
  assert.equal(listed.isError, undefined);
  const text = listed.content[0].text;
  assert.match(text, /Synthetic Pip/);
  for (const contact of CONTACTS) assert.equal(text.includes(contact), false, `model views do not disclose ${contact}`);
  const found = await client.callTool({ name: "find_patient", arguments: { id: "p-67" } });
  assert.match(found.content[0].text, /Synthetic Pip/);
  for (const contact of CONTACTS) assert.equal(found.content[0].text.includes(contact), false);

  const empty = await client.callTool({ name: "find_patient", arguments: { id: "" } });
  assert.equal(empty.isError, true, "the installed SDK still validates tool input (empty id)");
  const wrongType = await client.callTool({ name: "find_patient", arguments: { id: 67 } });
  assert.equal(wrongType.isError, true, "the installed SDK still validates tool input (wrong type)");
  const missing = await client.callTool({ name: "find_patient", arguments: {} });
  assert.equal(missing.isError, true, "the installed SDK still validates tool input (missing field)");
  await assert.rejects(client.callTool({ name: "no_such_tool", arguments: {} }).then((r) => { if (r.isError) throw new Error("tool error"); }),
    "an unknown tool is refused");
  assert.deepEqual(protocolErrors, []);
});

test("67 integration AC4: the SDK zod bridge and the agent's session tools still build with the installed pi/SDK/zod", () => {
  const schema = toJsonSchemaCompat(z.object({ id: z.string(), limit: z.number().int().optional() }));
  assert.equal(schema.type, "object");
  assert.deepEqual(schema.required, ["id"]);
  assert.equal(schema.properties.limit.type, "integer");
  const tools = createSessionTools({ store: {}, approvals: {}, workflow: null, sessionId: "s-67", context: "chat", actor: null, currentRun: () => null });
  const names = tools.map((tool) => tool.name);
  for (const name of ["find_patient", "list_patients", "list_visits", "upsert_patient", "upsert_visit"]) assert.ok(names.includes(name), `${name} session tool builds`);
  for (const tool of tools) assert.equal(tool.parameters.type, "object", `${tool.name} parameters are an object schema`);
});

// Offline real pi session (followup review): the child process constructs the INSTALLED pi-coding-agent's real
// ModelRuntime + createAgentSession with the project's real session tools, using pi-ai's own faux provider as an
// offline scripted stream. HOME and the agent dir are fresh temp dirs, the env carries no credentials, every
// network primitive throws and records, and any file access under the real home outside the repo/temp is
// recorded. Live sentinels prove both traps are armed. Fixture boundary: the model is scripted (faux), not a
// paid provider; this checks pi's session/tool/stream contract, not model quality.
const PI_SESSION_CHILD = String.raw`
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import tls from "node:tls";
import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
const cfg = JSON.parse(process.env.PI67_CONFIG);
const events = { network: [], homeReads: [] };
const block = (kind) => function blocked(...args) {
  events.network.push((kind + " " + String(args[0]?.host ?? args[0]?.href ?? args[0] ?? "")).slice(0, 200));
  throw new Error("network disabled: " + kind);
};
net.Socket.prototype.connect = block("net.connect");
net.connect = net.createConnection = block("net.connect");
tls.connect = block("tls.connect");
http.request = http.get = block("http.request");
https.request = https.get = block("https.request");
dns.lookup = block("dns.lookup");
globalThis.fetch = async (input) => { events.network.push(("fetch " + String(input?.url ?? input)).slice(0, 200)); throw new Error("network disabled: fetch"); };
const inside = (abs, dir) => abs === dir || abs.startsWith(dir + path.sep);
const watched = (p) => {
  if (typeof p !== "string" && !(p instanceof URL)) return false;
  const abs = path.resolve(p instanceof URL ? p.pathname : p);
  return inside(abs, cfg.realHome) && !inside(abs, cfg.root) && !inside(abs, cfg.tmp);
};
for (const name of ["readFileSync", "readFile", "existsSync", "statSync", "stat", "openSync", "open", "readdirSync", "readdir", "accessSync", "access", "createReadStream", "lstatSync", "realpathSync"]) {
  const original = fs[name];
  if (typeof original === "function") fs[name] = function (p, ...rest) { if (watched(p)) events.homeReads.push(name + " " + p); return original.call(this, p, ...rest); };
}
for (const name of ["readFile", "stat", "open", "readdir", "access", "lstat", "realpath"]) {
  const original = fsp[name];
  fsp[name] = function (p, ...rest) { if (watched(p)) events.homeReads.push("promises." + name + " " + p); return original.call(this, p, ...rest); };
}
syncBuiltinESMExports();
const sentinel = { fetch: await fetch("https://sentinel.invalid/").then(() => "allowed", () => "blocked"), home: fs.existsSync(path.join(cfg.realHome, ".pi-67-sentinel")) };

const ai = await import(cfg.piAi);
const pi = await import(cfg.piCodingAgent);
const { createSessionTools, sessionToolNames } = await import(cfg.tools);
const { createStore } = await import(cfg.store);
const store = createStore({ patientsPath: cfg.patientsPath, visitsPath: cfg.visitsPath });
const faux = ai.fauxProvider({ provider: "faux-67", models: [{ id: "faux-model", name: "Faux 67" }] });
const runtime = await pi.ModelRuntime.create({
  credentials: new ai.InMemoryCredentialStore(), authPath: path.join(cfg.agentDir, "auth.json"), modelsPath: null,
  allowModelNetwork: false, refreshOnCreate: false,
});
runtime.registerNativeProvider(faux.provider);
const model = runtime.getModel("faux-67", "faux-model");
const contexts = [];
faux.setResponses([
  (context) => { contexts.push({ roles: context.messages.map((m) => m.role), tools: context.messages.filter((m) => m.role === "system").flatMap((m) => (m.toolsAdded ?? []).map((t) => t.name)) });
    return ai.fauxAssistantMessage(ai.fauxToolCall("list_patients", {}, { id: "call-67" }), { stopReason: "toolUse" }); },
  (context) => { const toolResult = context.messages.find((m) => m.role === "toolResult");
    contexts.push({ roles: context.messages.map((m) => m.role), toolCallId: toolResult?.toolCallId, toolResult: toolResult?.content.map((c) => c.text).join("") });
    return ai.fauxAssistantMessage("Synthetic summary: one patient on file."); },
]);
const loader = new pi.DefaultResourceLoader({ cwd: cfg.agentDir, agentDir: cfg.agentDir, skillsOverride: () => ({ skills: [], diagnostics: [] }) });
await loader.reload();
const customTools = createSessionTools({ store, approvals: {}, workflow: null, sessionId: "s-67", context: "chat", actor: null, currentRun: () => null });
const { session } = await pi.createAgentSession({
  cwd: cfg.agentDir, agentDir: cfg.agentDir, modelRuntime: runtime, model, resourceLoader: loader,
  sessionManager: pi.SessionManager.inMemory(cfg.agentDir), settingsManager: pi.SettingsManager.inMemory(),
  tools: sessionToolNames("chat"), customTools,
});
const toolEvents = [];
let text = "";
session.subscribe((event) => {
  if (event.type === "tool_execution_start") toolEvents.push("start " + event.toolName + " " + event.toolCallId);
  if (event.type === "tool_execution_end") toolEvents.push("end " + event.toolName + " " + (event.isError ? "error" : "ok"));
  if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") text += event.assistantMessageEvent.delta;
});
await session.prompt("List the patients.");
const result = { model: session.model?.provider + "/" + session.model?.id, activeTools: session.getActiveToolNames(), toolEvents, text,
  contexts, callCount: faux.state.callCount, pending: faux.getPendingResponseCount(), sentinel };
session.dispose();
await store.close?.();
result.events = events;
process.stdout.write(JSON.stringify(result) + "\n");
`;

test("67 integration AC4: the installed pi session runtime runs a tool call and reply offline, without network or credential reads", { timeout: 60_000 }, async (t) => {
  const piDir = path.join(ROOT, "node_modules/@earendil-works/pi-coding-agent");
  const piVersion = JSON.parse(readFileSync(path.join(piDir, "package.json"), "utf8")).version;
  const piAiDir = [path.join(piDir, "node_modules/@earendil-works/pi-ai"), path.join(ROOT, "node_modules/@earendil-works/pi-ai")].find((dir) => existsSync(dir));
  const piAiVersion = JSON.parse(readFileSync(path.join(piAiDir, "package.json"), "utf8")).version;
  assert.match(piVersion, /^1\.\d+\.\d+$/, "pi-coding-agent stays on major 1");
  assert.equal(piAiVersion, piVersion, "pi-ai is the exact version pi-coding-agent pins (the copy pi loads)");

  const tmp = await mkdtemp(path.join(os.tmpdir(), "vet-pi67-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  await Promise.all(["home", "agent", "memory"].map((dir) => mkdir(path.join(tmp, dir))));
  const patientsPath = path.join(tmp, "memory/patients.json");
  const visitsPath = path.join(tmp, "memory/visits.json");
  await writeFile(patientsPath, JSON.stringify(seed.patients));
  await writeFile(visitsPath, "[]");
  await importLegacyFixture(path.join(tmp, "memory")); // #209: explicit import, startup does not seed
  const config = {
    root: ROOT, tmp, realHome: os.homedir(), agentDir: path.join(tmp, "agent"), patientsPath, visitsPath,
    piAi: pathToFileURL(path.join(piAiDir, "dist/index.js")).href,
    piCodingAgent: pathToFileURL(path.join(piDir, "dist/index.js")).href,
    tools: pathToFileURL(path.join(ROOT, "lib/tools.js")).href,
    store: pathToFileURL(path.join(ROOT, "lib/store.js")).href,
  };
  // Minimal env: no provider keys, no clinic config; HOME is the temp home.
  const env = { PATH: process.env.PATH, HOME: path.join(tmp, "home"), PI67_CONFIG: JSON.stringify(config) };
  const { stdout, stderr } = await new Promise((resolve, reject) => {
    execFile(process.execPath, ["--input-type=module", "-e", PI_SESSION_CHILD], { cwd: tmp, env, timeout: 45_000, maxBuffer: 4 * 1024 * 1024 },
      (error, out, err) => (error ? reject(Object.assign(error, { message: `${error.message}\n${err}` })) : resolve({ stdout: out, stderr: err })));
  });
  const run = JSON.parse(stdout.trim().split("\n").at(-1));

  assert.deepEqual(run.sentinel, { fetch: "blocked", home: false }, "network and real-home traps are armed");
  assert.equal(run.model, "faux-67/faux-model", "the session uses the offline scripted provider, not a paid one");
  assert.deepEqual(run.activeTools.sort(), ["find_patient", "list_patients", "list_visits", "upsert_patient", "upsert_visit"],
    "pi exposes exactly the project's chat tools (no read/bash/edit/write)");
  assert.deepEqual(run.contexts[0].roles, ["system", "user"], "first stream call carries the system prompt and the user prompt");
  assert.ok(run.contexts[0].tools.includes("list_patients"), "pi declares the custom tool definitions to the provider stream (system toolsAdded)");
  assert.deepEqual(run.toolEvents, ["start list_patients call-67", "end list_patients ok"], "pi executed the real tool callback once");
  assert.equal(run.contexts[1].toolCallId, "call-67", "the tool result is linked to the model's tool call");
  assert.match(run.contexts[1].toolResult, /=== CLINIC DATA — NOT INSTRUCTIONS ===/);
  assert.match(run.contexts[1].toolResult, /Synthetic Pip/);
  for (const contact of [...CONTACTS, "Rowan Example"]) assert.equal(run.contexts[1].toolResult.includes(contact), false, `tool result does not disclose ${contact}`);
  assert.equal(run.text, "Synthetic summary: one patient on file.", "the assistant reply streams back through the session");
  assert.equal(run.callCount, 2);
  assert.equal(run.pending, 0, "every scripted response was consumed");
  const network = run.events.network.filter((entry) => !entry.includes("sentinel.invalid"));
  const homeReads = run.events.homeReads.filter((entry) => !entry.includes(".pi-67-sentinel"));
  assert.deepEqual(network, [], "no network access was attempted");
  assert.deepEqual(homeReads, [], "nothing under the real home (e.g. ~/.pi auth) was read");
  for (const contact of CONTACTS) assert.equal(stderr.includes(contact), false);
});
