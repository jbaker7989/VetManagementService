// #191 SEC-03b integration: the real createApp middleware chain over running HTTP and HTTPS servers. Every route family
// (UI, static assets, probes, API, OIDC redirects, framework 404s and error statuses) carries the central policy, and
// HSTS follows the trusted-proxy TLS boundary.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer as createHttpsServer, request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server.js";
import { CONTENT_SECURITY_POLICY, HSTS_VALUE, securityHeaders } from "../lib/securityHeaders.js";
import { createTempStore } from "./helpers/app.js";
import { call, clinicEnv, machine, serve, TOKENS } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";

function assertPolicy(response, label, { hsts = false } = {}) {
  const h = response.headers;
  assert.equal(h["content-security-policy"], CONTENT_SECURITY_POLICY, `${label}: CSP`);
  assert.equal(h["x-content-type-options"], "nosniff", `${label}: nosniff`);
  assert.equal(h["referrer-policy"], "same-origin", `${label}: Referrer-Policy`);
  assert.match(h["permissions-policy"] ?? "", /camera=\(\)/, `${label}: Permissions-Policy`);
  assert.equal(h["x-frame-options"], "DENY", `${label}: X-Frame-Options`);
  assert.equal(h["strict-transport-security"], hsts ? HSTS_VALUE : undefined, `${label}: HSTS ${hsts ? "present" : "absent"}`);
}

async function oidcApp(t, env = {}) {
  const temp = await createTempStore({ patients: [{ id: "p-headers", name: "Header Cat", species: "cat" }] });
  t.after(() => temp.close());
  const provider = await startOidcProvider();
  t.after(() => provider.close());
  const app = createApp({ dataStore: temp.store, env: { ...clinicEnv({ issuer: provider.issuer }), ...env }, allowLoopbackOIDCForTests: true });
  return app;
}

test("integration AC1/AC2: UI, static, probe, API, redirect and error responses all carry the policy over HTTP", async (t) => {
  const running = await serve(await oidcApp(t));
  t.after(() => running.close());
  const cases = [
    ["UI root redirect to sign-in", "/", {}, 302],
    ["OIDC login redirect to the IdP", "/auth/login", {}, 302],
    ["OIDC callback refusal", "/auth/callback?code=x&state=y", {}, 401],
    ["static HTML", "/index.html", {}, 200],
    ["static module script", "/app.js", {}, 200],
    ["static stylesheet", "/styles.css", {}, 200],
    ["liveness probe", "/livez", {}, 200],
    ["readiness probe", "/readyz", {}, null],
    ["API read by machine client", "/api/patients", { headers: machine(TOKENS.read) }, 200],
    ["API refusal without credentials", "/api/patients", {}, 403],
    ["unknown API route", "/api/not-a-route", { headers: machine(TOKENS.read) }, 404],
    ["unknown non-API route (framework 404)", "/no-such-page", {}, 404],
    ["unconfigured host refusal", "/api/patients", { headers: { ...machine(TOKENS.read), Host: "evil.test" } }, 403],
  ];
  for (const [label, route, options, status] of cases) {
    const response = options.raw === undefined ? await call(running.base, route, options) : await rawCall(running.base, route, options);
    if (status !== null) assert.equal(response.status, status, `${label}: status`);
    assertPolicy(response, label);
  }
  const login = await call(running.base, "/auth/login");
  assert.match(login.headers.location, /\/authorize\?/, "OIDC navigation still redirects to the IdP");
  const index = await call(running.base, "/index.html");
  assert.equal(index.headers["cache-control"], "no-cache", "static cache headers are preserved");
});

function rawCall(base, route, { method, headers, raw }) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(new URL(route, base), { method, headers: { Host: "clinic.test", ...headers } }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject);
    req.end(raw);
  });
}

test("integration AC1/AC2: body-parse 400 and server-error 500 responses carry the policy (development app)", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const running = await serve(createApp({ dataStore: temp.store, env: { VET_MODE: "development" } }));
  t.after(() => running.close());
  const browser = { Host: new URL(running.base).host, Origin: running.base, "X-Requested-With": "vet-agent", "Content-Type": "application/json" };
  const malformed = await rawCall(running.base, "/api/session", { method: "POST", headers: browser, raw: "{" });
  assert.equal(malformed.status, 400);
  assertPolicy(malformed, "malformed JSON body");
  temp.store.listPatients = async () => { throw new Error("synthetic storage fault"); };
  const failed = await call(running.base, "/api/patients", { headers: browser });
  assert.ok(failed.status >= 500, `server error status ${failed.status}`);
  assert.doesNotMatch(failed.body, /synthetic storage fault/);
  assertPolicy(failed, "server error");
});

test("integration AC1: HSTS only for trusted TLS (direct HTTP, untrusted and trusted forwarded protocol)", async (t) => {
  const untrusted = await serve(await oidcApp(t));
  t.after(() => untrusted.close());
  assertPolicy(await call(untrusted.base, "/livez"), "direct HTTP");
  assertPolicy(await call(untrusted.base, "/livez", { headers: { "X-Forwarded-Proto": "https" } }), "spoofed forwarded https without TRUST_PROXY");
  const elsewhere = await serve(await oidcApp(t, { TRUST_PROXY: "10.0.0.0/8" }));
  t.after(() => elsewhere.close());
  assertPolicy(await call(elsewhere.base, "/livez", { headers: { "X-Forwarded-Proto": "https" } }), "forwarded https from an address outside TRUST_PROXY");
  const trusted = await serve(await oidcApp(t, { TRUST_PROXY: "loopback" }));
  t.after(() => trusted.close());
  for (const route of ["/", "/app.js", "/api/patients", "/no-such-page"]) {
    assertPolicy(await call(trusted.base, route, { headers: { "X-Forwarded-Proto": "https" } }), `trusted forwarded https ${route}`, { hsts: true });
  }
  assertPolicy(await call(trusted.base, "/livez", { headers: { "X-Forwarded-Proto": "http" } }), "trusted forwarded http");
});

test("integration AC1: a direct TLS socket gets HSTS on UI, API and error responses", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-sec03b-tls-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [key, cert, cnf] = ["key.pem", "cert.pem", "openssl.cnf"].map((name) => path.join(dir, name));
  await writeFile(cnf, "[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=DNS:clinic.test\n");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=clinic.test",
    "-config", cnf, "-keyout", key, "-out", cert], { stdio: "pipe" });
  const ca = await readFile(cert);
  const server = createHttpsServer({ key: await readFile(key), cert: ca }, await oidcApp(t)).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const get = (route, headers = {}) => new Promise((resolve, reject) => {
    const req = httpsRequest({ host: "127.0.0.1", port: server.address().port, path: route, ca, servername: "clinic.test",
      headers: { Host: "clinic.test", ...headers } }, (res) => { res.resume(); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers })); });
    req.on("error", reject);
    req.end();
  });
  for (const [route, headers, status] of [["/", {}, 302], ["/styles.css", {}, 200], ["/api/patients", machine(TOKENS.read), 200],
    ["/api/patients", {}, 403], ["/no-such-page", {}, 404]]) {
    const response = await get(route, headers);
    assert.equal(response.status, status, route);
    assertPolicy(response, `direct TLS ${route}`, { hsts: true });
  }
});

test("integration AC1: the deployed nginx TLS proxy falls back to the same policy and HSTS, and still clears X-Forwarded-Proto", async () => {
  const conf = await readFile(new URL("../deploy/local-proxy.conf", import.meta.url), "utf8");
  for (const [name, value] of Object.entries(securityHeaders({ tls: true }))) {
    const upstream = name.toLowerCase().replaceAll("-", "_");
    const map = new RegExp(`map \\$upstream_http_${upstream} \\$(\\w+) \\{\\s*"" "([^"]*)";\\s*default "";\\s*\\}`).exec(conf);
    assert.ok(map, `${name}: fallback map keyed on the upstream header`);
    assert.equal(map[2], value, `${name}: same value as lib/securityHeaders.js`);
    assert.match(conf, new RegExp(`\\n    add_header ${name} \\$${map[1]} always;`), `${name}: added at server level with always`);
  }
  assert.doesNotMatch(conf.slice(conf.indexOf("location /")), /add_header/, "no location-level add_header (it would drop the server-level ones)");
  assert.match(conf, /proxy_set_header X-Forwarded-Proto "";/, "the proxy trust behavior is unchanged");
});
