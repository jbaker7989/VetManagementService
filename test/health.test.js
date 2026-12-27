import { waitForReady } from "./helpers/readiness.js";
import { assertCatalogEnvelope } from "./helpers/catalog-contract.js";
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { unlink, writeFile } from "node:fs/promises";
import { createApp } from "../server.js";
import { createTempStore } from "./helpers/app.js";
import { importLegacyFixture } from "./helpers/legacyJson.js";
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
  // #209: legacy JSON is never read at startup, so the unavailable store is a malformed authority row.
  await temp.store.checkReady();
  const db = authorityRows(temp);
  db.prepare("INSERT INTO records (collection, id, position, data) VALUES ('patients', 'p-bad', 99, '\"Synthetic private value\"')").run();
  db.close();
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
  const ready = (signal) => fetch(`${running.url}/readyz`, { signal });
  await unlink(temp.patientsPath);
  await unlink(temp.visitsPath);
  assert.equal((await ready()).status, 200);
  const db = authorityRows(temp);
  db.prepare("INSERT INTO records (collection, id, position, data) VALUES ('patients', 'p-bad', 99, '[]')").run();
  assert.equal((await ready()).status, 503, "a stored row with the wrong shape fails readiness");
  db.prepare("DELETE FROM records WHERE id = 'p-bad'").run();
  db.close();
  assert.equal((await waitForReady(ready)).status, 200);
  await writeFile(path.join(path.dirname(temp.patientsPath), "backups"), "not a directory");
  assert.equal((await ready()).status, 503);
  assert.equal((await fetch(`${running.url}/livez`)).status, 200);

  // #209: legacy input with the wrong collection shape is ignored by readiness (startup never reads it) and refused by
  // the explicit import before anything is written.
  const legacy = await createTempStore();
  t.after(() => legacy.close());
  await writeFile(legacy.patientsPath, "{}");
  const legacyApp = await serve(createApp({ dataStore: legacy.store }));
  t.after(() => legacyApp.close());
  assert.equal((await fetch(`${legacyApp.url}/readyz`)).status, 200);
  await assert.rejects(importLegacyFixture(path.dirname(legacy.patientsPath), { store: legacy.store }), { code: "LEGACY_INVALID" });
  assert.deepEqual(await legacy.store.listPatients(), []);
});


const malformedRows = [["null", null], ["missing id", { name: "Synthetic private name" }], ["array", []], ["string", "Synthetic private value"], ["number", 42]];

async function assertReadiness(url, status, { recover = false } = {}) {
  for (const route of ["/readyz", "/health"]) for (const method of ["GET", "HEAD"]) {
    const probe = async signal => {
      const response = await fetch(`${url}${route}`, { method, signal });
      return { status: response.status, body: await response.text(), cache: response.headers.get("cache-control") };
    };
    const response = recover ? await waitForReady(probe) : await probe();
    assert.equal(response.status, status, `${method} ${route}`);
    assert.equal(response.cache, "no-store");
    if (method === "HEAD") assert.equal(response.body, "");
    else assertCatalogEnvelope(JSON.parse(response.body), { status: status === 200 ? "ok" : "unavailable" }, true);
    assert.doesNotMatch(response.body, /Synthetic private|bad-row|records|sqlite/i);
  }
  assert.equal((await fetch(`${url}/livez`)).status, 200);
}

for (const collection of ["patients", "visits"]) for (const [label, row] of malformedRows) {
  test(`#127 HTTP readiness: SQLite ${collection} ${label} row and in-place UPDATE repair`, async t => {
    const temp = await createTempStore({ patients: [{ id: "p-1", name: "Milo", species: "cat" }], visits: [{ id: "v-1", patientId: "p-1" }] });
    const running = await serve(createApp({ dataStore: temp.store }));
    t.after(async () => { await running.close(); await temp.close(); });
    await assertReadiness(running.url, 200);
    const db = authorityRows(temp);
    t.after(() => db.close());
    db.prepare("INSERT INTO records (collection, id, position, data) VALUES (?, 'bad-row', 99, ?)").run(collection, JSON.stringify(row));
    await assertReadiness(running.url, 503);
    // Keep the SQL row/key/position in place: operators repair the authoritative JSON data column.
    db.prepare("UPDATE records SET data = ? WHERE collection = ? AND id = 'bad-row'").run(JSON.stringify({ id: "bad-row", ...(collection === "visits" ? { patientId: "p-1" } : {}) }), collection);
    await assertReadiness(running.url, 200, { recover: true });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM records WHERE collection = ? AND id = 'bad-row'").get(collection).n, 1);
  });

  // #209: a malformed legacy row no longer reaches readiness (startup never reads the file); the explicit import
  // refuses it with nothing written, and imports the repaired file.
  test(`#127/#209 HTTP readiness: legacy ${collection} ${label} row is ignored by readiness and refused by the import until repaired`, async t => {
    const temp = await createTempStore();
    const file = collection === "patients" ? temp.patientsPath : temp.visitsPath;
    await writeFile(file, JSON.stringify([row]));
    const running = await serve(createApp({ dataStore: temp.store }));
    t.after(async () => { await running.close(); await temp.close(); });
    await assertReadiness(running.url, 200);
    const dir = path.dirname(temp.patientsPath);
    await assert.rejects(importLegacyFixture(dir, { store: temp.store }), { code: "LEGACY_INVALID" });
    assert.deepEqual([await temp.store.listPatients(), await temp.store.listVisits()], [[], []]);
    await writeFile(file, JSON.stringify([{ id: "repaired-1", ...(collection === "visits" ? { patientId: null } : {}) }]));
    assert.equal((await importLegacyFixture(dir, { store: temp.store })).outcome, "imported");
    await assertReadiness(running.url, 200);
  });
}
