import { assertCatalogEnvelope } from "./helpers/catalog-contract.js";
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { unlink, writeFile } from "node:fs/promises";
import { createApp } from "../server.js";
import { createTempStore } from "./helpers/app.js";
import { DatabaseSync } from "node:sqlite";
import { AUTHORITY_FILE } from "../lib/store.js";

// #15: after the one-time validated import, the transactional datastore is the authority and the JSON
// files are compatibility projections. Readiness guarantees are therefore exercised against authority rows.
const authorityRows = (temp) => new DatabaseSync(path.join(path.dirname(temp.patientsPath), AUTHORITY_FILE));
import { once } from "node:events";
import { request } from "node:http";

async function serve(app) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    server,
    url: `http://127.0.0.1:${server.address().port}`,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}

test("Story 3: /health returns ready status without patient data", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p1", owner: { name: "Sensitive Owner", phone: "555-0100" } }] });
  const running = await serve(createApp({ dataStore: temp.store }));
  t.after(async () => { await running.close(); await temp.close(); });
  const response = await fetch(`${running.url}/health`);
  assert.equal(response.status, 200);
  const body = await response.text();
  assertCatalogEnvelope(JSON.parse(body), { status: "ok" }, true);
  assert.doesNotMatch(body, /Sensitive Owner|555-0100/);
});

test("Story 3: /health reports unavailable without storage error details", async (t) => {
  const temp = await createTempStore();
  await writeFile(temp.patientsPath, "{ invalid json");
  const running = await serve(createApp({ dataStore: temp.store }));
  t.after(async () => { await running.close(); await temp.close(); });
  const response = await fetch(`${running.url}/health`);
  assert.equal(response.status, 503);
  assertCatalogEnvelope(await response.json(), { status: "unavailable" }, true);
});

test("Story 3: /health honors the allowed Host header", async (t) => {
  const temp = await createTempStore();
  const running = await serve(createApp({ dataStore: temp.store, env: {} }));
  t.after(async () => { await running.close(); await temp.close(); });
  const response = await new Promise((resolve, reject) => {
    const req = request(running.url, { headers: { Host: "attacker.invalid" } }, resolve);
    req.on("error", reject);
    req.end();
  });
  response.resume();
  assert.equal(response.statusCode, 403);
});

test("readiness accepts fresh storage and rejects incorrect collection shapes and unusable backup paths", async (t) => {
  const temp = await createTempStore();
  const running = await serve(createApp({ dataStore: temp.store }));
  t.after(async () => { await running.close(); await temp.close(); });
  const ready = () => fetch(`${running.url}/readyz`);
  await unlink(temp.patientsPath);
  await unlink(temp.visitsPath);
  assert.equal((await ready()).status, 200);
  const db = authorityRows(temp);
  db.prepare("INSERT INTO records (collection, id, position, data) VALUES ('patients', 'p-bad', 99, '[]')").run();
  assert.equal((await ready()).status, 503, "a stored row with the wrong shape fails readiness");
  db.prepare("DELETE FROM records WHERE id = 'p-bad'").run();
  db.close();
  assert.equal((await ready()).status, 200);
  await writeFile(path.join(path.dirname(temp.patientsPath), "backups"), "not a directory");
  assert.equal((await ready()).status, 503);
  assert.equal((await fetch(`${running.url}/livez`)).status, 200);

  // Legacy input with the wrong collection shape is rejected before any import.
  const legacy = await createTempStore();
  t.after(() => legacy.close());
  await writeFile(legacy.patientsPath, "{}");
  const legacyApp = await serve(createApp({ dataStore: legacy.store }));
  t.after(() => legacyApp.close());
  assert.equal((await fetch(`${legacyApp.url}/readyz`)).status, 503);
  await writeFile(legacy.patientsPath, "[]");
  assert.equal((await fetch(`${legacyApp.url}/readyz`)).status, 200);
});

test("SEC-002 malformed patient and visit rows fail both readiness aliases and recover after repair", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "Milo", species: "cat" }], visits: [{ id: "v-1", patientId: "p-1" }] });
  const running = await serve(createApp({ dataStore: temp.store }));
  t.after(async () => { await running.close(); await temp.close(); });
  const probe = async (route) => {
    const response = await fetch(`${running.url}${route}`);
    return { status: response.status, body: await response.text(), cache: response.headers.get("cache-control") };
  };
  assert.equal((await probe("/readyz")).status, 200);
  const db = authorityRows(temp);
  t.after(() => db.close());
  for (const collection of ["patients", "visits"]) {
    db.prepare("INSERT INTO records (collection, id, position, data) VALUES (?, 'bad-row', 99, 'null')").run(collection);
    for (const route of ["/readyz", "/health"]) {
      const failed = await probe(route);
      assert.equal(failed.status, 503);
      assertCatalogEnvelope(JSON.parse(failed.body), { status: "unavailable" }, true);
      assert.equal(failed.cache, "no-store");
      const head = await fetch(`${running.url}${route}`, { method: "HEAD" });
      assert.equal(head.status, 503);
      assert.equal(await head.text(), "");
    }
    assert.equal((await probe("/livez")).status, 200);
    db.prepare("DELETE FROM records WHERE collection = ? AND id = 'bad-row'").run(collection);
    assert.equal((await probe("/readyz")).status, 200);
    assert.equal((await probe("/health")).status, 200);
  }
});
