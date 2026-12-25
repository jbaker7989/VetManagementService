// #138 DB-05 end-to-end: the normal entry points. A real HTTP server with the real loopback OIDC sign-in and the
// database roster on a real SQLite store; the operator catalog CLI (`node scripts/catalog.js`) as a separate process
// against the same clinic database; the running app's normal catalog consumer (/api/rx/status) and its refresh.
// Synthetic data only (fabricated DEA number with a valid check digit; synthetic catalog fixture).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createDatabaseRoster } from "../lib/rosterStore.js";
import { prepareReferenceData } from "../lib/referenceData.js";
import { resetActiveCatalog } from "../lib/rx/activeCatalog.js";
import { createTempStore } from "./helpers/app.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { TOKENS, call, clinicEnv, machine, serve, signIn } from "./helpers/audit-history.js";
import { writeSyntheticCatalog } from "./helpers/catalogFixture.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DEA = "AN1234563";
const members = [
  { sub: "oidc|admin-1", id: "admin-1", role: "admin" },
  { sub: "oidc|vet", id: "vet", role: "veterinarian" },
  { sub: "oidc|desk", id: "desk", role: "staff" },
];

function runCli(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, "scripts/catalog.js"), ...args], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function fixture(t) {
  const work = await mkdtemp(path.join(os.tmpdir(), "roster-catalog-e2e-"));
  const temp = await createTempStore({ patients: [{ id: "p1", name: "Rex", species: "dog", owner: { name: "Owner One" } }], visits: [] });
  const env = clinicEnv({ members });
  const claims = {};
  const provider = await startOidcProvider({ subject: "oidc|admin-1", claims });
  const appEnv = { ...env, OIDC_ISSUER: provider.issuer, ...clinicEnv({ issuer: provider.issuer, members }) };
  await temp.store.bindClinic("north");
  const roster = createDatabaseRoster({ authority: temp.store.authority, env: appEnv });
  // The process start-up path: database catalog mode, one-time roster import, deploy load of the reviewed artefacts.
  const v1 = await writeSyntheticCatalog(path.join(work, "v1"), { catalogVersion: "2027-01" });
  const prepared = await prepareReferenceData({ store: temp.store, roster, env: appEnv, artifactsDir: v1, rosterPath: path.join(work, "absent.json"), gates: { minDrugs: 1 } });
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 60000 });
  const app = createApp({ dataStore: temp.store, approvals: gate, veterinarians: roster, env: appEnv, allowLoopbackOIDCForTests: true });
  const running = await serve(app);
  t.after(async () => {
    resetActiveCatalog();
    await gate.cancelAll(); await running.close(); await provider.close(); await temp.close();
    await rm(work, { recursive: true, force: true });
  });
  const as = async (sub) => { claims.sub = sub; return { ...await signIn(running.base, provider), "Content-Type": "application/json" }; };
  const cliEnv = { VET_STORAGE: "sqlite", VET_CLINIC_ID: "north" };
  const events = () => temp.store.authority.read(async (tx) => await tx.listEvents({ limit: 1000 }));
  return { ...temp, work, base: running.base, as, app, roster, prepared, cliEnv, events, dataDir: path.dirname(temp.patientsPath) };
}

const json = (response) => JSON.parse(response.body);

test("e2e AC2/AC3: an admin adds, edits, deactivates and reactivates a vet through the API; others are refused; audit is masked", async (t) => {
  const f = await fixture(t);
  const admin = await f.as("oidc|admin-1");
  const created = await call(f.base, "/api/admin/veterinarians", { method: "POST", headers: admin,
    body: { name: " Dr. Amina Okafor ", specialty: "Dentistry", staffId: "vet", deaRegistration: DEA, deaExpiresAt: "2030-06-30" } });
  assert.equal(created.status, 201, created.body);
  const vet = json(created);
  assert.equal(vet.name, "Dr. Amina Okafor");
  assert.equal(vet.deaRegistrationMasked, "*******63");
  assert.equal(created.body.includes(DEA), false, "the API never returns the DEA number");

  const edited = await call(f.base, `/api/admin/veterinarians/${vet.id}`, { method: "POST", headers: admin, body: { specialty: "Oral surgery", expectedRevision: 1 } });
  assert.equal(edited.status, 200, edited.body);
  assert.equal(json(edited).revision, 2);
  const stale = await call(f.base, `/api/admin/veterinarians/${vet.id}`, { method: "POST", headers: admin, body: { specialty: "Stale tab", expectedRevision: 1 } });
  assert.equal(stale.status, 409, "a stale UI cannot overwrite a newer edit");
  const invalid = await call(f.base, `/api/admin/veterinarians/${vet.id}`, { method: "POST", headers: admin, body: { deaRegistration: "AB1234560", deaExpiresAt: "2030-01-01", expectedRevision: 2 } });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.includes("AB1234560"), false, "errors never echo the value");
  const hijack = await call(f.base, `/api/admin/veterinarians/${vet.id}`, { method: "POST", headers: admin, body: { id: "vet-001", expectedRevision: 2 } });
  assert.equal(hijack.status, 400);

  // The ordinary roster consumer sees the change; deactivation removes the vet from it, reactivation restores it.
  const visible = async () => json(await call(f.base, "/api/veterinarians", { headers: admin })).map((entry) => entry.id);
  assert.deepEqual(await visible(), [vet.id]);
  assert.equal(json(await call(f.base, `/api/admin/veterinarians/${vet.id}`, { method: "POST", headers: admin, body: { active: false, expectedRevision: 2 } })).active, false);
  assert.deepEqual(await visible(), []);
  // Hard deletes are refused: a bodyless DELETE by the request guard's JSON rule (415), a JSON one by the route (405).
  assert.equal((await call(f.base, `/api/admin/veterinarians/${vet.id}`, { method: "DELETE", headers: admin })).status, 415);
  // Node's client does not frame a DELETE body by itself, so the length is sent explicitly.
  const deleted = await call(f.base, `/api/admin/veterinarians/${vet.id}`, { method: "DELETE", headers: { ...admin, "Content-Length": "2" }, body: {} });
  assert.equal(deleted.status, 405, `hard deletes are refused: ${deleted.body}`);
  assert.equal((await f.roster.listAll()).length, 1);
  assert.equal(json(await call(f.base, `/api/admin/veterinarians/${vet.id}`, { method: "POST", headers: admin, body: { active: true, expectedRevision: 3 } })).active, true);
  const listed = await call(f.base, "/api/admin/veterinarians", { headers: admin });
  assert.equal(listed.status, 200);
  assert.deepEqual(json(listed).map((entry) => [entry.id, entry.active, entry.revision, entry.deaRegistrationMasked]), [[vet.id, true, 4, "*******63"]]);
  assert.equal(listed.body.includes(DEA), false);

  // Non-admin staff, a machine client and unauthenticated callers are refused, durably, with nothing changed.
  for (const headers of [await f.as("oidc|vet"), await f.as("oidc|desk")]) {
    assert.equal((await call(f.base, "/api/admin/veterinarians", { method: "POST", headers, body: { name: "Dr. X" } })).status, 403);
    assert.equal((await call(f.base, `/api/admin/veterinarians/${vet.id}`, { method: "POST", headers, body: { active: false, expectedRevision: 4 } })).status, 403);
    assert.equal((await call(f.base, "/api/admin/veterinarians", { headers })).status, 403);
  }
  const bot = { ...machine(TOKENS.auditExport), "Content-Type": "application/json" };
  assert.equal((await call(f.base, "/api/admin/veterinarians", { method: "POST", headers: bot, body: { name: "Dr. X" } })).status, 403);
  assert.equal((await call(f.base, "/api/admin/veterinarians", { method: "POST", headers: { Origin: "https://clinic.test", "X-Requested-With": "vet-agent", "Content-Type": "application/json" }, body: { name: "Dr. X" } })).status, 401);
  assert.equal((await f.roster.listAll()).length, 1);

  const events = await f.events();
  const changes = events.filter((event) => /^clinic\.veterinarian\.(created|updated|deactivated|reactivated)$/.test(event.action));
  assert.deepEqual(changes.map((event) => event.action),
    ["clinic.veterinarian.created", "clinic.veterinarian.updated", "clinic.veterinarian.deactivated", "clinic.veterinarian.reactivated"]);
  assert.deepEqual(changes.map((event) => event.actor.id), ["admin-1", "admin-1", "admin-1", "admin-1"]);
  assert.ok(changes.every((event) => event.clinicId === "north" && event.metadata.collection === "veterinarians"));
  assert.deepEqual(changes[1].metadata.fields, ["specialty"]);
  const denials = events.filter((event) => event.action === "clinic.veterinarian.admin" && event.outcome === "denied");
  assert.ok(denials.length >= 7, `denials recorded (${denials.length})`);
  assert.ok(events.some((event) => event.action === "clinic.veterinarian.admin" && event.outcome === "denied" && event.metadata.status === 405));
  assert.equal(JSON.stringify(events).includes(DEA), false, "no DEA number in any audit event");
});

test("e2e AC5–AC8: the catalog CLI loads and activates a reviewed version and the running app serves it; refusals keep the active version", async (t) => {
  const f = await fixture(t);
  const vet = await f.as("oidc|vet");
  const status = async () => json(await call(f.base, "/api/rx/status", { headers: vet })).catalog.version;
  assert.equal(f.prepared.bundle.catalogVersion, "2027-01", "start-up deploy load activated the bundled version");
  assert.equal(await status(), "2027-01");

  const v2 = await writeSyntheticCatalog(path.join(f.work, "v2"), { catalogVersion: "2027-02",
    diff: { catalogVersion: "2027-02", added: [], removed: [], withdrawn: [], changed: [] } });
  const cli = (...args) => runCli([...args, "--data-dir", f.dataDir], f.cliEnv);
  const loaded = await cli("load", "--dir", v2);
  assert.equal(loaded.code, 0, loaded.stderr);
  assert.match(loaded.stdout, /catalog: loaded 2027-02/);
  const reloaded = await cli("load", "--dir", v2);
  assert.match(reloaded.stdout, /catalog: unchanged 2027-02/, "an identical re-load is a no-op");

  // Same version, different artefacts: refused; a tampered artefact: refused; nothing activated.
  const conflict = await writeSyntheticCatalog(path.join(f.work, "v2b"), { catalogVersion: "2027-02", count: 5 });
  const refused = await cli("load", "--dir", conflict);
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /catalog: refused \(version_conflict 2027-02\)/);
  await writeSyntheticCatalog(path.join(f.work, "v3"), { catalogVersion: "2027-03", tamperAfterManifest: "extra-label-drugs.json" });
  const tampered = await cli("load", "--dir", path.join(f.work, "v3"));
  assert.equal(tampered.code, 2);
  assert.match(tampered.stderr, /catalog: refused \(artifact_mismatch extra-label-drugs\.json\)/);
  // The default gates refuse a tiny catalog; refusing activation changes nothing.
  const gated = await cli("activate", "--version", "2027-02");
  assert.equal(gated.code, 2);
  assert.match(gated.stderr, /count-floor/);
  await f.app.locals.refreshCatalog();
  assert.equal(await status(), "2027-01");

  const activated = await cli("activate", "--version", "2027-02", "--min-drugs", "1");
  assert.equal(activated.code, 0, activated.stderr);
  assert.match(activated.stdout, /catalog: activated 2027-02 \(previous 2027-01\)/);
  assert.equal(await status(), "2027-01", "the running process serves its installed version until it refreshes");
  await f.app.locals.refreshCatalog();
  assert.equal(await status(), "2027-02", "the normal consumer reads the database's active version");
  const shown = await cli("status");
  assert.match(shown.stdout, /active 2027-02/);
  assert.match(shown.stdout, /2027-01 .* loaded/);

  const rolled = await cli("rollback", "--version", "2027-01", "--min-drugs", "1");
  assert.equal(rolled.code, 0, rolled.stderr);
  await f.app.locals.refreshCatalog();
  assert.equal(await status(), "2027-01");
  const activations = (await f.events()).filter((event) => event.action === "clinic.catalog.activated");
  assert.deepEqual(activations.map((event) => event.target.id), ["2027-01", "2027-02", "2027-01"]);
  assert.ok(activations.every((event) => event.clinicId === "north" && event.actor.type === "system"));
  // A CLI configured for another clinic cannot touch this clinic's catalog.
  const wrongClinic = await runCli(["activate", "--version", "2027-02", "--min-drugs", "1", "--data-dir", f.dataDir], { ...f.cliEnv, VET_CLINIC_ID: "south" });
  assert.equal(wrongClinic.code, 2);
  await f.app.locals.refreshCatalog();
  assert.equal(await status(), "2027-01");
});
