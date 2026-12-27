import { waitForReady } from "./helpers/readiness.js";
import { assertCatalogEnvelope } from "./helpers/catalog-contract.js";
// #21 end-to-end through the normal entry points: the admin migration CLI as a real process
// (`node scripts/legacy-history-import.js dry-run|apply`), then a real OIDC staff sign-in and the
// real HTTP history/export routes over a socket, and `node server.js` readiness for R-3.
// Real SQLite throughout. Synthetic fixtures only; no network beyond 127.0.0.1.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createApp } from "../server.js";
import { createStore } from "../lib/store.js";
import { parseCsv } from "../lib/csv.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { call, clinicEnv, serve, signIn } from "./helpers/audit-history.js";
import { devServerEnv } from "./helpers/serverEnv.js";
import { importLegacyFixture } from "./helpers/legacyJson.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "legacy-history-import.js");
const SENSITIVE = ["555-023-3333", "e2e-owner@example.test", "3 E2E Synthetic Avenue", "synthetic e2e clinical note", "shared-browser", "10.23.0.4"];
const noSensitive = (text) => { for (const secret of SENSITIVE) assert.ok(!text.includes(secret), `leaked ${secret}`); };
const staff = { type: "staff", id: "vet-1", clinicId: "north", role: "veterinarian" };
const owner = { name: "E2E Owner", phone: "555-023-3333", email: "e2e-owner@example.test", address: "3 E2E Synthetic Avenue" };

function cli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function legacyClinic(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "vet-legacy-e2e-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "memory");
  await mkdir(path.join(dir, "backups"), { recursive: true });
  await writeFile(path.join(dir, "patients.json"), JSON.stringify([{ id: "p-0001", name: "E2E Cat", species: "cat", owner }]));
  await writeFile(path.join(dir, "visits.json"), "[]");
  await writeFile(path.join(dir, "backups", "changes.jsonl"), [
    { id: "e2e00001", at: "2026-01-10T08:00:00.000Z", source: "chat", sessionId: "shared-browser", actor: staff, type: "patient", recordId: "p-0001", before: null, after: { id: "p-0001", name: "E2E Cat", owner } },
    { id: "e2e00002", at: "2026-01-11T08:00:00.000Z", source: "ui", sessionId: "shared-browser", type: "patient", recordId: "p-0001", before: { id: "p-0001", owner: { phone: "555-000-0000" } }, after: { id: "p-0001", owner, notes: "synthetic e2e clinical note" } },
  ].map((row) => JSON.stringify(row)).join("\n") + "\n");
  const exportPath = path.join(root, "pre-15-activity.log");
  await writeFile(exportPath, [
    JSON.stringify({ ts: "2026-02-01T09:00:00.000Z", level: "info", event: "api_activity", action: "patient_contact_read", outcome: "success", recordId: "p-0001", ip: "10.23.0.4", sessionId: "shared-browser" }),
    JSON.stringify({ ts: "2026-02-01T09:05:00.000Z", level: "info", event: "tool_call", tool: "upsert_patient", args: { owner: { phone: "555-023-3333" } }, sessionId: "shared-browser" }),
    "{\"ts\":\"2026-02-01T09:06:00.000Z\",\"event\":\"api_act",
  ].join("\n"));
  // The clinic's normal deployment cuts over (#15) and binds the volume once.
  await importLegacyFixture(dir); // #209: the #15 cutover is the explicit one-time import
  const store = createStore({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json") });
  await store.bindClinic("north");
  await store.close();
  return { root, dir, exportPath };
}

test("#21 e2e: the migration CLI dry-runs, applies and re-applies; a signed-in admin sees imported provenance, cutoff and gaps in history and export", async (t) => {
  const { dir, exportPath } = await legacyClinic(t);
  const args = ["--data-dir", dir, "--clinic-id", "north", "--activity-export", exportPath, "--json"];

  const inventory = await cli(["inventory", ...args]);
  assert.equal(inventory.code, 0, inventory.stderr);
  const listed = JSON.parse(inventory.stdout);
  assert.deepEqual(listed.sources.map(({ kind, label, rowCount }) => [kind, label, rowCount]), [
    ["canonical_revision", "canonical-revisions", 2],
    ["retained_change_log", listed.sources[1].label, 2],
    ["change_log", "backups/changes.jsonl", 2],
    ["activity_export", "supplied-activity-export-1", 3],
  ]);
  assert.match(listed.sources[1].label, /^backups\/legacy-import-[0-9TZ.-]+\/changes\.jsonl$/);

  const dry = await cli(["dry-run", ...args]);
  assert.equal(dry.code, 0, dry.stderr);
  const planned = JSON.parse(dry.stdout);
  assert.deepEqual(planned.totals, { total: 9, accepted: 4, rejected: 1, duplicate: 4, balanced: true });
  assert.deepEqual(planned.rejections, { truncated_tail: 1 });
  const human = await cli(["dry-run", ...args.filter((arg) => arg !== "--json")]);
  assert.equal(human.code, 0);
  assert.match(human.stdout, /accepted 4 \+ rejected 1 \+ duplicate 4 = total 9/);
  for (const output of [inventory, dry, human]) { noSensitive(output.stdout + output.stderr); assert.ok(!(output.stdout + output.stderr).includes(dir), "no paths printed"); }

  const apply = await cli(["apply", ...args]);
  assert.equal(apply.code, 0, apply.stderr);
  const applied = JSON.parse(apply.stdout);
  assert.deepEqual(applied.totals, planned.totals);
  const reapply = await cli(["apply", ...args]);
  assert.equal(reapply.code, 0, reapply.stderr);
  assert.deepEqual(JSON.parse(reapply.stdout).totals, { total: 9, accepted: 0, rejected: 1, duplicate: 8, balanced: true });
  noSensitive(apply.stdout + apply.stderr + reapply.stdout + reapply.stderr);

  // The clinic's normal staff entry point: OIDC sign-in, then authenticated history and export.
  const store = createStore({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json") });
  t.after(() => store.close());
  const provider = await startOidcProvider({ subject: "oidc|admin-1" });
  t.after(() => provider.close());
  const running = await serve(createApp({ dataStore: store, env: clinicEnv({ clinicId: "north", issuer: provider.issuer }), allowLoopbackOIDCForTests: true }));
  t.after(() => running.close());
  const headers = await signIn(running.base, provider);
  const get = (route) => call(running.base, route, { headers });

  const history = await get("/api/audit/history?recordId=p-0001&limit=100");
  assert.equal(history.status, 200);
  noSensitive(history.body);
  const items = JSON.parse(history.body).items.filter((item) => item.provenance === "legacy_import");
  assert.deepEqual(items.map((item) => [item.action, item.timestamp, item.executor.attribution, item.import.identity, item.import.sourceKind]), [
    ["patient.create", "2026-01-10T08:00:00.000Z", "legacy_recorded", "recorded", "canonical_revision"],
    ["patient.update", "2026-01-11T08:00:00.000Z", "unknown", "unknown", "canonical_revision"],
    ["patient_contact_read", "2026-02-01T09:00:00.000Z", "unknown", "unknown", "activity_export"],
  ]);
  for (const item of items) {
    assert.notEqual(item.import.importedAt, item.timestamp, "import time is kept apart from the original time");
    assert.equal(item.import.coverageCutoff, applied.coverage.coverageCutoff);
  }
  const timeWindow = JSON.parse((await get("/api/audit/history?from=2026-01-01T00:00:00Z&to=2026-01-31T00:00:00Z")).body);
  assert.deepEqual(timeWindow.items.map((item) => item.timestamp), ["2026-01-10T08:00:00.000Z", "2026-01-11T08:00:00.000Z"], "original times are searchable");

  const runs = JSON.parse((await get("/api/audit/history?action=storage.legacy_import")).body).items;
  assert.equal(runs.length, 2, "apply and re-apply each left one reconciled summary");
  const [firstRun] = runs;
  assert.deepEqual(firstRun.metadata, { totalCount: 9, acceptedCount: 4, rejectedCount: 1, duplicateCount: 4, sourceCount: 4, source: "migration" });
  assert.equal(firstRun.import.kind, "legacy_import_run");
  assert.equal(firstRun.import.comprehensiveSince, applied.coverage.coverageCutoff);
  assert.deepEqual(firstRun.import.rejections, { truncated_tail: 1 });
  assert.deepEqual(firstRun.import.gaps.map((gap) => gap.reason), ["no_retained_source_before", "between_sources", "before_cutoff"]);
  assert.ok(firstRun.import.uncertainty.includes("reads_not_captured"));
  assert.ok(firstRun.import.uncertainty.includes("rejected_rows_present"));

  const exportJson = await get("/api/audit/export?format=json&action=storage.legacy_import");
  assert.equal(exportJson.status, 200);
  assert.deepEqual(JSON.parse(exportJson.body).events.map((event) => event.import.gaps.length), [3, 3]);
  const exportCsv = await get("/api/audit/export?format=csv&recordId=p-0001");
  assert.equal(exportCsv.status, 200);
  const rows = parseCsv(exportCsv.body).filter((row) => row.provenance === "legacy_import");
  assert.equal(rows.length, 3);
  assert.equal(JSON.parse(rows[0].import).originalId, "e2e00001");
  for (const response of [exportJson, exportCsv]) noSensitive(response.body);
});

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// #209: startup no longer reads the legacy files, so the unsupported identifier is caught by the one-time import (the
// clinic is never served with it), check-ids gives the value-free repair guidance, and the repaired import is served.
test("#21/#209 e2e (R-3): the import refuses a non-token legacy ID, check-ids gives value-free repair guidance, and node server.js serves the repaired import", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "vet-legacy-r3-e2e-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "memory");
  await mkdir(dir);
  const patientsPath = path.join(dir, "patients.json");
  const valid = { id: "p-0001", name: "E2E Cat", species: "cat", owner };
  await writeFile(patientsPath, JSON.stringify([valid, { id: "legacy patient 7", name: "Space Pet", owner }]));
  await writeFile(path.join(dir, "visits.json"), "[]");
  const migrate = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, "scripts", "migrate-legacy-json.js"), "--source", dir, "--data-dir", dir],
      { cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = ""; let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });

  const refused = await migrate();
  assert.equal(refused.code, 2, "the import refuses the unsupported identifier");
  assert.match(refused.stderr, /refused \(SOURCE_INVALID\)/);
  assert.doesNotMatch(refused.stdout + refused.stderr, /legacy patient 7|Space Pet|555-023/);

  const check = await cli(["check-ids", "--data-dir", dir]);
  assert.equal(check.code, 2, "unsupported identifiers are an operator-actionable refusal");
  assert.match(check.stdout, /patients: 1 record identifier\(s\) are not audit-referenceable at position\(s\) 2/);
  assert.match(check.stdout, /No identifier was changed/);
  assert.doesNotMatch(check.stdout + check.stderr, /legacy patient 7|Space Pet|555-023/);

  // The documented repair (fix the legacy source, no mapping applied by software), then the import and a start.
  await writeFile(patientsPath, JSON.stringify([valid, { id: "legacy-patient-7", name: "Space Pet", owner }]));
  assert.equal((await migrate()).code, 0);
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT, env: devServerEnv({ PATH: process.env.PATH, HOME: process.env.HOME, VET_DATA_DIR: dir, HOST: "127.0.0.1", PORT: String(port) }), stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  t.after(async () => { if (child.exitCode === null) { child.kill("SIGKILL"); await once(child, "exit"); } });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start: ${output}`)), 15000);
    child.stdout.on("data", () => { if (output.includes("running at")) { clearTimeout(timer); resolve(); } });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${output}`)); });
  });
  const url = `http://127.0.0.1:${port}`;
  const probe = async (route, init) => { const response = await fetch(`${url}${route}`, init); return { status: response.status, body: await response.text() }; };
  assert.equal((await probe("/livez")).status, 200);
  assert.equal((await waitForReady(signal => probe("/readyz", { signal }))).status, 200);
  assert.equal((await cli(["check-ids", "--data-dir", dir])).code, 0);
  assert.doesNotMatch(output, /Space Pet|555-023/);
});
