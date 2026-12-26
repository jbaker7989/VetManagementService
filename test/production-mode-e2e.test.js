// #190 SEC-03a end-to-end: the real `node server.js` entry point. A missing, unknown or under-configured mode
// refuses to start before anything listens; development mode starts loudly and tells the browser its mode.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createTempStore } from "./helpers/app.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WARNING = "VetScribe is running in DEVELOPMENT mode: not for real clinic data";

function run(env, { until, timeoutMs = 20000, onReady } = {}) {
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  let ready = false;
  child.stdout.setEncoding("utf8").on("data", async (chunk) => {
    stdout += chunk;
    if (!ready && until?.test(stdout)) {
      ready = true;
      try { await onReady?.(); } finally { child.kill("SIGTERM"); }
    }
  });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
  return once(child, "close").then(([status, signal]) => { clearTimeout(timer); return { status, signal, stdout, stderr }; });
}

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function base(t) {
  const temp = await createTempStore();
  t.after(() => temp.close());
  return { VET_DATA_DIR: path.dirname(temp.patientsPath), HOST: "127.0.0.1", PORT: String(await freePort()) };
}

const refused = (server, label) => {
  assert.notEqual(server.status, 0, `${label}: must stop startup`);
  assert.equal(server.signal, null, `${label}: exited on its own`);
  assert.doesNotMatch(server.stdout, /running at/, `${label}: nothing listened`);
};

test("e2e AC1: node server.js refuses to start without VET_MODE or with an unknown value, without echoing it", { timeout: 60000 }, async (t) => {
  const env = await base(t);
  const missing = await run(env, { until: /running at/ });
  refused(missing, "missing VET_MODE");
  assert.match(missing.stderr, /VET_MODE is required/);
  for (const value of ["prod-ish-value", "staging"]) {
    const unknown = await run({ ...env, VET_MODE: value }, { until: /running at/ });
    refused(unknown, value);
    assert.match(unknown.stderr, /VET_MODE must be development or production/);
    assert.ok(!unknown.stderr.includes(value), "the value is never printed");
  }
});

test("e2e AC2: production lists every missing staff-identity setting at once, by name only", { timeout: 60000 }, async (t) => {
  const env = await base(t);
  const server = await run({ ...env, VET_MODE: "production", VET_MCP_DIRECT_WRITES: "true",
    VET_OIDC_CLIENT_SECRET: "s3cr3t-client-secret-value", VET_STAFF_MEMBERS: "[]" }, { until: /running at/ });
  refused(server, "production without identity");
  for (const name of ["VET_CLINIC_ID", "VET_OIDC_ISSUER", "VET_OIDC_CLIENT_ID", "VET_OIDC_REDIRECT_URI", "VET_STAFF_MEMBERS"]) {
    assert.match(server.stderr, new RegExp(name), name);
  }
  // #208: the removed MCP variable is no longer a production startup problem (the MCP server ignores it).
  assert.doesNotMatch(server.stderr, /VET_MCP_DIRECT_WRITES/);
  assert.ok(!server.stderr.includes("s3cr3t-client-secret-value"));
  // One startup refusal, one line: every reason is in the same message.
  assert.equal(server.stderr.split("\n").filter((line) => /production/i.test(line)).length, 1, server.stderr);
});

test("e2e AC6: development mode starts with one loud warning and the browser config says development", { timeout: 60000 }, async (t) => {
  const env = await base(t);
  let config;
  const server = await run({ ...env, VET_MODE: "development" }, {
    until: /running at/,
    onReady: async () => {
      const url = `http://127.0.0.1:${env.PORT}`;
      const response = await fetch(`${url}/api/config`, { headers: { Origin: url, "X-Requested-With": "vet-agent" } });
      config = { status: response.status, body: await response.json() };
    },
  });
  assert.match(server.stdout, /running at/, server.stderr);
  assert.equal(`${server.stdout}\n${server.stderr}`.split("\n").filter((line) => line.includes(WARNING)).length, 1);
  assert.deepEqual(config, { status: 200, body: { mode: "development" } });
});
