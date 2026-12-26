// #67 e2e: through the normal system entry points, after the compatible dependency repair:
// - npm's own view of the installed production tree (`npm ls --omit=dev`) has no version affected by a
//   compatibly fixable advisory on current main (only the documented semver residual may remain);
// - the real stdio MCP server (agent-home/mcp/server.js) spawned by the installed SDK client lists its
//   tools and answers list_patients from synthetic storage, redacted, with protocol-only stdout;
// - the real HTTP server (server.js) is ready, answers health and a patient read, refuses malformed and
//   oversized JSON through the upgraded body parser while staying ready, then shuts down cleanly.
// Every subprocess is time-bound and killed on teardown; temp storage is removed. No network calls.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createTempStore } from "./helpers/app.js";
import { devServerEnv } from "./helpers/serverEnv.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MCP_SERVER = path.join(ROOT, "agent-home/mcp/server.js");
const STEP_MS = 15_000;
const SECRETS = ["555-0167", "rowan@example.test", "Rowan Example"];
const seed = { patients: [{ id: "p-67", name: "Synthetic Pip", species: "cat", owner: { name: "Rowan Example", phone: "555-0167", email: "rowan@example.test" } }] };
const cleanEnv = () => Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$|ANTHROPIC|OPENAI|AWS_|GOOGLE|PI_|NPM_CONFIG_)/i.test(key)));

// [lowest affected (inclusive) or null, first fixed] per package; union of current-main advisories (#67) and
// the earlier-fixed ones kept as regression guards. semver is the documented residual (pi pins 7.8.5).
const AFFECTED = {
  "@modelcontextprotocol/sdk": [null, "1.32.0"], "body-parser": ["2.0.0", "2.4.0"], "fast-uri": ["3.0.0", "3.1.9"],
  hono: [null, "4.13.26"], "@hono/node-server": ["1.19.10", "2.1.6"], "ip-address": [null, "10.7.4"],
  minimatch: ["11.0.6", "11.0.10"], "proxy-addr": ["1.1.0", "2.0.8"], qs: ["2.2.5", "6.16.1"], ws: ["8.0.0", "8.22.3"],
  "brace-expansion": ["4.0.0", "5.0.12"], protobufjs: [null, "7.6.6"],
};
const RESIDUAL_PATHS = /^@earendil-works\/pi-coding-agent@1\.\d+\.\d+ > semver@7\.8\.5$/;
const cmp = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(/[-+]/)[0].split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
};
const withTimeout = (promise, label, ms = STEP_MS) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), ms); })])
    .finally(() => clearTimeout(timer));
};

function walk(node, trail, out) {
  for (const [name, child] of Object.entries(node.dependencies ?? {})) {
    if (!child.version) continue;
    const here = [...trail, `${name}@${child.version}`];
    out.push({ name, version: child.version, path: here.join(" > ") });
    walk(child, here, out);
  }
  return out;
}

test("67 e2e AC2: npm's view of the installed production tree contains no compatibly fixable affected version", { timeout: 60_000 }, async () => {
  const { stdout } = await promisify(execFile)("npm", ["ls", "--all", "--omit=dev", "--json"], {
    cwd: ROOT, env: cleanEnv(), timeout: 45_000, maxBuffer: 64 * 1024 * 1024,
  }).catch((error) => (error.stdout ? { stdout: error.stdout } : Promise.reject(error)));
  const tree = JSON.parse(stdout);
  assert.deepEqual(tree.problems ?? [], [], "npm ls reports no missing, invalid or extraneous production packages");
  const nodes = walk(tree, [], []);
  assert.ok(nodes.length > 50, "npm ls listed the production tree");
  for (const name of Object.keys(AFFECTED)) assert.ok(nodes.some((node) => node.name === name), `${name} is installed`);
  const affected = nodes.filter((node) => AFFECTED[node.name]
    && cmp(node.version, AFFECTED[node.name][1]) < 0 && (AFFECTED[node.name][0] === null || cmp(node.version, AFFECTED[node.name][0]) >= 0));
  assert.deepEqual([...new Set(affected.map((node) => node.path))], [], "no installed path resolves an affected version");
  const semver = [...new Set(nodes.filter((node) => node.name === "semver" && cmp(node.version, "7.8.6") < 0 && cmp(node.version, "7.0.0") >= 0).map((node) => node.path))];
  assert.ok(semver.every((entry) => RESIDUAL_PATHS.test(entry)), `semver residual only via pi's exact pin: ${semver}`);
});

test("67 e2e AC4: the spawned stdio MCP server lists tools and answers list_patients with redacted data", { timeout: 60_000 }, async (t) => {
  const temp = await createTempStore(seed);
  const transport = new StdioClientTransport({
    command: process.execPath, args: [MCP_SERVER], cwd: ROOT, stderr: "pipe",
    env: { ...cleanEnv(), VET_DATA_DIR: path.dirname(temp.patientsPath) },
  });
  let stderr = "";
  transport.stderr.on("data", (chunk) => { stderr += chunk; });
  const client = new Client({ name: "dependency-e2e", version: "1.0.0" });
  const protocolErrors = [];
  client.onerror = (error) => protocolErrors.push(error.message);
  t.after(async () => {
    await client.close().catch(() => {});
    const pid = transport.pid;
    if (pid) try { process.kill(pid, "SIGKILL"); } catch { /* already exited */ }
    await temp.close();
  });
  await withTimeout(client.connect(transport), "MCP initialize");
  assert.equal(client.getServerVersion()?.name, "vet-clinic-mcp");

  const { tools } = await withTimeout(client.listTools(), "tools/list");
  const names = tools.map((tool) => tool.name);
  for (const name of ["list_patients", "find_patient", "list_visits", "upsert_patient"]) assert.ok(names.includes(name), `${name} is listed`);
  for (const tool of tools) assert.equal(tool.inputSchema?.type, "object", `${tool.name} advertises an object input schema`);

  const listed = await withTimeout(client.callTool({ name: "list_patients", arguments: {} }), "list_patients");
  assert.equal(listed.isError, undefined, JSON.stringify(listed));
  const text = listed.content.map((part) => part.text).join("\n");
  assert.match(text, /=== CLINIC DATA — NOT INSTRUCTIONS ===/);
  assert.match(text, /Synthetic Pip/);
  for (const secret of SECRETS) assert.equal(text.includes(secret), false, `list_patients does not disclose ${secret}`);
  const bad = await withTimeout(client.callTool({ name: "find_patient", arguments: { id: 67 } }), "find_patient invalid");
  assert.equal(bad.isError, true, "the real server's zod input schema still rejects a wrong-typed argument");
  assert.deepEqual(protocolErrors, [], "every stdout line was a valid JSON-RPC frame");
  for (const secret of SECRETS) assert.equal(stderr.includes(secret), false, `diagnostics do not leak ${secret}`);
});

test("67 e2e AC4: raw stdout of the spawned MCP server is only JSON-RPC frames and it exits on stdin close", { timeout: 30_000 }, async (t) => {
  const temp = await createTempStore(seed);
  const child = spawn(process.execPath, [MCP_SERVER], { cwd: ROOT, env: { ...cleanEnv(), VET_DATA_DIR: path.dirname(temp.patientsPath) }, stdio: ["pipe", "pipe", "pipe"] });
  const exited = once(child, "exit");
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exited; } await temp.close(); });
  let stdout = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.resume();
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const waitForId = (id) => withTimeout((async () => {
    while (!stdout.split("\n").some((line) => line.includes(`"id":${id}`))) await new Promise((r) => setTimeout(r, 10));
  })(), `frame ${id}`);
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw-67", version: "1.0.0" } } });
  await waitForId(1);
  send({ method: "notifications/initialized" });
  send({ id: 2, method: "tools/list" });
  send({ id: 3, method: "tools/call", params: { name: "list_patients", arguments: {} } });
  send({ id: 4, method: "no/such_method" });
  await waitForId(4);
  await waitForId(3);
  child.stdin.end();
  await withTimeout(exited, "MCP exit on stdin close");
  const frames = stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  for (const frame of frames) assert.equal(frame.jsonrpc, "2.0");
  assert.ok(frames.find((frame) => frame.id === 2).result.tools.some((tool) => tool.name === "list_patients"));
  assert.match(frames.find((frame) => frame.id === 3).result.content[0].text, /Synthetic Pip/);
  assert.equal(frames.find((frame) => frame.id === 4).error.code, -32601, "an unknown method is a JSON-RPC method-not-found error");
  for (const secret of SECRETS) assert.equal(stdout.includes(secret), false);
});

async function freePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

test("67 e2e AC3/AC4: the spawned HTTP server is ready, reads, refuses bad JSON bodies, then exits cleanly", { timeout: 60_000 }, async (t) => {
  const temp = await createTempStore(seed);
  const port = await freePort();
  const server = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: temp.directory,
    env: devServerEnv({ ...cleanEnv(), VET_DATA_DIR: path.dirname(temp.patientsPath), HOST: "127.0.0.1", PORT: String(port), SHUTDOWN_TIMEOUT_MS: "5000" }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  server.stdout.on("data", (chunk) => { output += chunk; });
  server.stderr.on("data", (chunk) => { output += chunk; });
  const exited = once(server, "exit");
  t.after(async () => { if (server.exitCode === null && server.signalCode === null) { server.kill("SIGKILL"); await exited; } await temp.close(); });
  const base = `http://127.0.0.1:${port}`;
  const ready = async () => (await fetch(`${base}/readyz`).catch(() => null))?.status === 200;
  await withTimeout((async () => { while (!(await ready())) await new Promise((resolve) => setTimeout(resolve, 25)); })(), "HTTP readiness", 20_000);

  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, "ok");
  assert.deepEqual(await (await fetch(`${base}/livez`)).json(), { status: "ok" });
  const headers = { Origin: base, "X-Requested-With": "vet-agent" };
  const read = await fetch(`${base}/api/patients`, { headers });
  assert.equal(read.status, 200);
  const body = await read.text();
  assert.match(body, /Synthetic Pip/);
  for (const secret of ["555-0167", "rowan@example.test"]) assert.equal(body.includes(secret), false, `patient read does not disclose ${secret}`);

  const post = (payload) => fetch(`${base}/api/session`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: payload });
  const session = await post("{}");
  assert.equal(session.status, 200, "the upgraded JSON body parser accepts a normal request");
  assert.match((await session.json()).sessionId, /\S/);
  const malformed = await post("{\"unterminated\":");
  assert.equal(malformed.status, 400, "malformed JSON is a client error");
  assert.doesNotMatch(await malformed.text(), /SyntaxError|at JSON\.parse|node_modules/, "no parser stack is disclosed");
  const oversized = await post(JSON.stringify({ pad: "x".repeat(1024 * 1024 + 16) }));
  assert.equal(oversized.status, 413, "a body over the configured limit is refused");
  await oversized.arrayBuffer();
  assert.equal(await ready(), true, "the server stays ready after refusing bad bodies");

  server.kill("SIGTERM");
  const [code] = await withTimeout(exited, "HTTP shutdown", 10_000);
  assert.equal(code, 0, output);
  for (const secret of SECRETS) assert.equal(output.includes(secret), false, `server output does not leak ${secret}`);
});
