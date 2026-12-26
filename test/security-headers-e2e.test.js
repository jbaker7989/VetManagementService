// #191 SEC-03b end-to-end: the real `node server.js` entry point serves the clinic UI, API and errors with the central
// browser policy; HSTS appears only when a trusted proxy hop reports TLS.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createTempStore } from "./helpers/app.js";
import { devServerEnv } from "./helpers/serverEnv.js";
import { CONTENT_SECURITY_POLICY, HSTS_VALUE } from "../lib/securityHeaders.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startServer(t, extra = {}) {
  const temp = await createTempStore({ patients: [{ id: "p-e2e", name: "Policy Cat", species: "cat" }] });
  t.after(() => temp.close());
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT, stdio: ["ignore", "pipe", "pipe"],
    env: devServerEnv({ PATH: process.env.PATH, HOME: process.env.HOME, VET_DATA_DIR: path.dirname(temp.patientsPath),
      HOST: "127.0.0.1", PORT: String(port), ...extra }),
  });
  t.after(async () => { if (child.exitCode === null) { child.kill("SIGTERM"); await once(child, "close"); } });
  let output = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start: ${output.slice(-500)}`)), 20000);
    child.stdout.setEncoding("utf8").on("data", (chunk) => { if (/running at/.test(chunk)) { clearTimeout(timer); resolve(); } });
    child.once("close", () => { clearTimeout(timer); reject(new Error(`server exited: ${output.slice(-500)}`)); });
  });
  const base = `http://127.0.0.1:${port}`;
  return (route, init = {}) => fetch(`${base}${route}`, { redirect: "manual", ...init,
    headers: { Origin: base, "X-Requested-With": "vet-agent", ...init.headers } });
}

function assertPolicy(response, label, hsts) {
  assert.equal(response.headers.get("content-security-policy"), CONTENT_SECURITY_POLICY, `${label}: CSP`);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff", `${label}: nosniff`);
  assert.equal(response.headers.get("referrer-policy"), "same-origin", `${label}: Referrer-Policy`);
  assert.match(response.headers.get("permissions-policy") ?? "", /microphone=\(\)/, `${label}: Permissions-Policy`);
  assert.equal(response.headers.get("strict-transport-security"), hsts ? HSTS_VALUE : null, `${label}: HSTS`);
}

test("e2e AC1/AC2: node server.js sends the policy on UI, API and errors, and HSTS only via a trusted TLS hop", { timeout: 60000 }, async (t) => {
  const direct = await startServer(t);
  const page = await direct("/");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<script type="module" src="\/app.js"><\/script>/);
  assertPolicy(page, "UI page", false);
  const session = await direct("/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(session.status, 200, "a same-origin browser POST still works");
  assertPolicy(session, "API POST", false);
  const patients = await direct("/api/patients");
  assert.match(await patients.text(), /Policy Cat/);
  assertPolicy(patients, "API read", false);
  assertPolicy(await direct("/api/not-a-route"), "API 404", false);
  assertPolicy(await direct("/missing.html"), "UI 404", false);
  assertPolicy(await direct("/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" }), "API 400", false);
  assertPolicy(await direct("/livez", { headers: { "X-Forwarded-Proto": "https" } }), "spoofed proto, no trusted proxy", false);

  const proxied = await startServer(t, { TRUST_PROXY: "loopback" });
  for (const route of ["/", "/api/patients", "/api/not-a-route"]) {
    assertPolicy(await proxied(route, { headers: { "X-Forwarded-Proto": "https" } }), `trusted TLS hop ${route}`, true);
  }
  assertPolicy(await proxied("/livez"), "trusted hop without forwarded TLS", false);
});
