import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createApp } from "../server.js";
import { createTempStore } from "./helpers/app.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { startStubProvider, stubModelsJson } from "./helpers/stubProvider.js";
import { passingClinicalReport } from "./helpers/clinicalReportFixture.js";
import { readerFixture, PG_SKIP } from "./helpers/archiveReaderPg.js";
import { assertPrivate, client, launch, makeCertificate, root, second, secret, workspace } from "./helpers/credentialLifecycle.js";

test("#192 E1 AC1/AC3: machine credentials overlap across restarts and the normal HTTP scrape shows expiry", { timeout: 180_000 }, async (t) => {
  const work = await workspace(t);
  const [expired, oldToken, newToken] = [secret(), secret(), secret()];
  const now = second();
  const pem = makeCertificate(work.directory);
  const start = (clients, extra) => launch(t, work, { VET_API_CLIENTS: JSON.stringify(clients), VET_METRICS_ENABLED: "true",
    VET_TLS_CERT_FILE: pem, ...extra });
  const expiredRecord = client(expired, now - 1, "old");
  const oldRecord = client(oldToken, now + 1123200);
  const newRecord = client(newToken, now + 1296000);
  const call = (app, token, route = "/api/me") => fetch(app.url + route, { headers: { Authorization: `Bearer ${token}` } });
  const overlap = await start([expiredRecord, oldRecord, newRecord]);
  await overlap.ready();
  assert.equal((await call(overlap, expired)).status, 401);
  for (const token of [oldToken, newToken]) {
    const response = await call(overlap, token);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).integration.id, newRecord.id);
  }
  const metrics = await (await call(overlap, newToken, "/api/metrics")).text();
  assert.match(metrics, /^vet_credential_expiry_seconds\{kind="machine_token",id="1"\} -\d/m);
  assert.match(metrics, /^vet_credential_expiry_seconds\{kind="machine_token",id="3"\} \d/m);
  assert.match(metrics, /^vet_credential_expiry_seconds\{kind="certificate",id="tls"\} \d/m);
  await overlap.stop();

  const rotated = await start([newRecord]);
  await rotated.ready();
  assert.equal((await call(rotated, oldToken)).status, 401);
  assert.equal((await call(rotated, newToken)).status, 200);
  await rotated.stop();

  const refused = await start([client(newToken)], { VET_MODE: "production", VET_CLINIC_ID: "north", VET_STORAGE: "postgres",
    DATABASE_URL: "postgres://app@127.0.0.1:1/vetscribe", VET_PG_SSL: "require", VET_OIDC_ISSUER: "https://idp.example.test",
    VET_OIDC_CLIENT_ID: "fixture-client", VET_OIDC_REDIRECT_URI: "https://app.example.test/auth/callback",
    VET_STAFF_MEMBERS: JSON.stringify([{ sub: "staff", id: "staff", role: "staff" }]) });
  const [status, signal] = await refused.exited;
  assert.notEqual(status, 0);
  assert.equal(signal, null);
  assert.match(refused.output(), /VET_API_CLIENTS.*exp/);
  assert.doesNotMatch(refused.output(), /running at/);
  assertPrivate(assert, metrics + [overlap, rotated, refused].map((app) => app.output()).join(""), [expired, oldToken, newToken, pem, newRecord.sha256]);
});

test("#192 E2a AC1: confidential staff sign-in works after rotating at the IdP and restarting the app", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const [oldSecret, nextSecret] = [secret(), secret()];
  let active = oldSecret;
  const provider = await startOidcProvider({ subject: "staff", clientSecret: () => active });
  t.after(() => provider.close());
  await temp.store.bindClinic("north");
  let diagnostics = "";
  t.mock.method(process.stderr, "write", (line) => { diagnostics += line; return true; });
  async function login(clientSecret) {
    const { createServer } = await import("node:http");
    const server = createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    const close = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
    const url = `http://127.0.0.1:${server.address().port}`;
    try {
      server.on("request", createApp({ dataStore: temp.store, allowLoopbackOIDCForTests: true,
        env: { VET_MODE: "development", VET_CLINIC_ID: "north", VET_OIDC_CLIENT_ID: "vet-test-client", VET_OIDC_CLIENT_SECRET: clientSecret,
          VET_OIDC_ISSUER: provider.issuer, VET_OIDC_REDIRECT_URI: `${url}/auth/callback`,
          VET_STAFF_MEMBERS: JSON.stringify([{ sub: "staff", id: "desk", role: "staff" }]) } }));
      const bootstrap = await fetch(`${url}/auth/login`, { redirect: "manual" });
      const Cookie = bootstrap.headers.getSetCookie().find((cookie) => cookie.startsWith("__Host-vet-oidc=")).split(";")[0];
      const code = await fetch(bootstrap.headers.get("location"), { redirect: "manual" });
      const signed = await fetch(code.headers.get("location"), { redirect: "manual", headers: { Cookie } });
      const staff = signed.headers.getSetCookie().find((cookie) => cookie.startsWith("__Host-vet-staff="));
      if (!staff) return signed.status;
      return (await fetch(`${url}/api/config`, { headers: { Cookie: staff.split(";")[0], Origin: url, "X-Requested-With": "vet-agent" } })).status;
    } finally { await close(); }
  }
  assert.equal(await login(oldSecret), 200);
  active = nextSecret;
  assert.ok([401, 403, 503].includes(await login(oldSecret)));
  assert.equal(await login(nextSecret), 200);
  assertPrivate(assert, diagnostics, [oldSecret, nextSecret]);
});

test("#192 E2b AC1: restart loads a rotated model credential accepted by the loopback provider", { timeout: 180_000 }, async (t) => {
  const work = await workspace(t);
  const piDir = path.join(work.directory, "pi");
  await mkdir(piDir);
  const [oldKey, nextKey] = [secret(), secret()];
  let expected = oldKey;
  const model = await startStubProvider({ authorize: (authorization) => authorization === `Bearer ${expected}` });
  t.after(() => model.close());
  const config = stubModelsJson({ primary: model, failover: model });
  Object.assign(config.providers.openai, { apiKey: "OPENAI_API_KEY", authHeader: true });
  await writeFile(path.join(piDir, "models.json"), JSON.stringify(config), { mode: 0o600 });
  const settings = { PI_CODING_AGENT_DIR: piDir, PI_OFFLINE: "1", VET_AGENT_MODELS: "openai/stub-failover" };
  const report = path.join(work.directory, "clinical-report.json");
  await writeFile(report, JSON.stringify(await passingClinicalReport({ provider: "openai", id: "stub-failover" })));
  const recorded = spawnSync(process.execPath, [path.join(root, "scripts/eval-record.js"), "--suite", "clinical", report], {
    cwd: work.directory, env: { PATH: process.env.PATH, HOME: work.directory, VET_DATA_DIR: work.memory, VET_MODE: "development", ...settings },
  });
  assert.equal(recorded.status, 0);
  const initial = await launch(t, work, { ...settings, OPENAI_API_KEY: oldKey });
  await initial.ready();
  async function chat(app, wanted) {
    const headers = { Origin: app.url, "X-Requested-With": "vet-agent", "Content-Type": "application/json" };
    const { sessionId } = await (await fetch(app.url + "/api/session", { method: "POST", headers, body: "{}" })).json();
    model.set({ type: "text", text: wanted });
    const response = await fetch(app.url + "/api/chat", { method: "POST", headers, body: JSON.stringify({ message: "Hello", sessionId }) });
    assert.equal(response.status, 200);
    const stream = await response.text();
    assertPrivate(assert, stream + app.output(), [oldKey, nextKey]);
    const events = stream.trim().split("\n").map((line) => JSON.parse(line));
    const text = events.filter((event) => event.type === "text").map((event) => event.delta).join("");
    assert.equal(text, wanted, `the current credential reached the stub model (${model.requests} accepted requests)`);
    assert.equal(events.at(-1).type, "done");
  }
  await chat(initial, "Before model rotation.");
  await initial.stop();
  expected = nextKey;
  const rotated = await launch(t, work, { ...settings, OPENAI_API_KEY: nextKey });
  await rotated.ready();
  await chat(rotated, "After model rotation.");
  await rotated.stop();
  assertPrivate(assert, initial.output() + rotated.output(), [oldKey, nextKey]);
});

test("#192 E3 AC1: app readiness recovers after a real PostgreSQL app password change and restart", { skip: PG_SKIP, timeout: 240_000 }, async (t) => {
  const f = await readerFixture(t);
  const work = await workspace(t);
  const before = f.passwords.app;
  const stale = f.urlFor("app");
  const start = (url) => launch(t, work, { VET_STORAGE: "postgres", DATABASE_URL: url });
  const original = await start(stale);
  await original.ready();
  f.passwords.app = secret();
  await f.admin.query(`ALTER ROLE ${f.roles.app} PASSWORD '${f.passwords.app}'`);
  await original.stop();
  const old = await start(stale);
  await old.ready("/livez");
  assert.equal((await fetch(old.url + "/readyz")).status, 503);
  await old.stop();
  const app = await start(f.urlFor("app"));
  await app.ready();
  await app.stop();
  assertPrivate(assert, original.output() + old.output() + app.output(), [before, f.passwords.app]);
});
