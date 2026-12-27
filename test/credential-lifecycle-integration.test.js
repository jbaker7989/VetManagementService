import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { X509Certificate } from "node:crypto";
import pg from "pg";
import { createApp } from "../server.js";
import { createTempStore } from "./helpers/app.js";
import { readerFixture, PG_SKIP } from "./helpers/archiveReaderPg.js";
import { assertPrivate, client, makeCertificate, second, secret, workspace } from "./helpers/credentialLifecycle.js";

test("#192 I1 AC1/AC3: SQLite records expired machine auth and the metrics scrape reads a PEM certificate", async (t) => {
  const work = await workspace(t);
  const pem = makeCertificate(work.directory);
  const temp = await createTempStore();
  t.after(() => temp.close());
  await temp.store.bindClinic("north");
  const [oldToken, newToken] = [secret(), secret()];
  const clock = Date.now();
  const server = createApp({ dataStore: temp.store, now: () => clock, env: { VET_MODE: "development",
    VET_CLINIC_ID: "north", VET_OIDC_ISSUER: "https://idp.example.test", VET_OIDC_CLIENT_ID: "fixture",
    VET_OIDC_REDIRECT_URI: "https://app.example.test/auth/callback", VET_STAFF_MEMBERS: "[]",
    VET_API_CLIENTS: JSON.stringify([client(oldToken, second(clock)), client(newToken, second(clock) + 1123200)]),
    VET_METRICS_ENABLED: "true", VET_OIDC_CERT_FILE: pem,
  } }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const url = `http://127.0.0.1:${server.address().port}/api/metrics`;
  const scrape = (token) => fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const expired = await scrape(oldToken);
  assert.equal(expired.status, 401);
  const events = await temp.store.listAuditEvents({ action: "machine_authentication" });
  assert.ok(events.some((event) => event.metadata?.reason === "credential_expired"));
  const live = await scrape(newToken);
  assert.equal(live.status, 200);
  const metrics = await live.text();
  const certExpiry = new X509Certificate(await readFile(pem)).validToDate.getTime();
  assert.ok(metrics.includes(`vet_credential_expiry_seconds{kind="certificate",id="oidc"} ${(certExpiry - clock) / 1000}\n`));
  assertPrivate(assert, metrics + JSON.stringify(events) + await expired.text(), [oldToken, newToken, pem, "synthetic-private-cert"]);
});

test("#192 I2 AC1: PostgreSQL rotates owner, app and archive-reader passwords without changing their grants", { skip: PG_SKIP }, async (t) => {
  const f = await readerFixture(t);
  const checks = {
    migrator: "SELECT pg_get_userbyid(nspowner) = current_user AS ok FROM pg_namespace WHERE nspname = 'vetscribe'",
    app: "SELECT has_table_privilege(current_user, 'vetscribe.records', 'INSERT') AS ok",
    reader: "SELECT has_table_privilege(current_user, 'vetscribe.agent_messages', 'SELECT') AND NOT has_table_privilege(current_user, 'vetscribe.agent_messages', 'INSERT') AS ok",
  };
  for (const [role, sql] of Object.entries(checks)) {
    const url = f.urlFor(role);
    const before = f.pool(role);
    assert.equal((await before.query(sql)).rows[0].ok, true);
    f.passwords[role] = secret();
    await f.admin.query(`ALTER ROLE ${f.roles[role]} PASSWORD '${f.passwords[role]}'`);
    assert.equal((await before.query(sql)).rows[0].ok, true);
    const stale = new pg.Pool({ connectionString: url });
    try { await assert.rejects(stale.query(sql), { code: "28P01" }); } finally { await stale.end(); }
    assert.equal((await f.pool(role).query(sql)).rows[0].ok, true);
  }
});
