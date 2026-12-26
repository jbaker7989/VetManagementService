// #37 end-to-end: the normal system entry point (a spawned `node server.js` on a real clinic volume, real
// HTTP, registered machine audit credentials) pages newest-first history while another process appends.
// Synthetic fixtures only.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createStore } from "../lib/store.js";
import { createTempStore } from "./helpers/app.js";
import { TOKENS, call, clinicEnv, machine, seedAuditRows, systemActor } from "./helpers/audit-history.js";
import { devServerEnv } from "./helpers/serverEnv.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const json = (response) => JSON.parse(response.body);
const SAME_TIME = new Date("2026-04-01T09:00:00.000Z");

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startServer(t, dataDir) {
  const port = await freePort();
  const env = devServerEnv({ PATH: process.env.PATH, HOME: process.env.HOME, VET_DATA_DIR: dataDir, ...clinicEnv(), HOST: "127.0.0.1", PORT: String(port) });
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await once(child, "exit"); } });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start: ${output}`)), 15000);
    child.stdout.on("data", () => { if (output.includes("running at")) { clearTimeout(timer); resolve(); } });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${output}`)); });
  });
  return { base: `http://127.0.0.1:${port}`, output: () => output };
}

test("NH-037 end-to-end: spawned server pages newest-first across chunk boundaries, refuses opposite-order cursors and keeps export ascending", { timeout: 60000 }, async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-0001", name: "Synthetic Pet", species: "cat", owner: { phone: "555-037-0099" } }] });
  t.after(() => temp.close());
  // Identical timestamps, a 2,400-row history (three datastore chunks) and one foreign-clinic row.
  await seedAuditRows(temp, Array.from({ length: 2_400 }, (_, i) => ({
    input: { actor: systemActor(), action: i % 600 === 0 ? "patient.update" : "seed.read", outcome: "success", target: { type: "patient", id: "p-0001" } }, now: SAME_TIME,
  })));
  await seedAuditRows(temp, [{ input: { actor: systemActor("south"), action: "patient.update", outcome: "success", target: { type: "patient", id: "p-south" } }, boundClinicId: "south", now: SAME_TIME }]);
  await temp.store.close?.();
  const server = await startServer(t, path.dirname(temp.patientsPath));
  const get = (route, token = TOKENS.auditRead) => call(server.base, route, { headers: machine(token) });
  assert.equal((await get("/api/patients", TOKENS.read)).status, 200, "an ordinary read binds the clinic volume");

  // Another process appends while the admin pages: none of it may enter the snapshot.
  const writer = createStore({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath });
  t.after(() => writer.close?.());
  const first = await get("/api/audit/history?order=desc&action=patient.update&limit=2");
  assert.equal(first.status, 200, first.body);
  let page = json(first);
  const watermark = page.page.upperWatermark;
  const seen = [...page.items];
  const appended = [];
  while (page.page.nextCursor) {
    appended.push((await writer.appendAuditEvent({ action: "patient.update", outcome: "success", actor: systemActor(), target: { type: "patient", id: "p-0001" } })).sequence);
    const next = await get(`/api/audit/history?order=desc&action=patient.update&limit=2&cursor=${encodeURIComponent(page.page.nextCursor)}`);
    assert.equal(next.status, 200, next.body);
    page = json(next);
    assert.equal(page.page.upperWatermark, watermark);
    seen.push(...page.items);
  }
  const stored = (await writer.listAuditEvents({ action: "patient.update", limit: 10000 })).filter((e) => e.sequence <= watermark && e.clinicId !== "south");
  assert.deepEqual(seen.map((e) => e.sequence), stored.map((e) => e.sequence).reverse(), "newest first, by sequence, exactly once");
  assert.ok(seen.length >= 4 && seen.every((e) => e.clinicId === "north"));
  assert.ok(appended.length >= 1 && appended.every((s) => !seen.some((e) => e.sequence === s)), "a concurrent process's appends stay outside the snapshot");

  // Unfiltered descending first page starts at the watermark; its own self-audit is outside it.
  const head = json(await get("/api/audit/history?order=desc&limit=3"));
  assert.equal(head.items[0].sequence, head.page.upperWatermark);
  assert.ok(head.items.every((e) => e.action !== "audit_history_read" || e.sequence <= head.page.upperWatermark));
  const opposite = await get(`/api/audit/history?order=asc&limit=3&cursor=${encodeURIComponent(head.page.nextCursor)}`);
  assert.equal(opposite.status, 400, "a cursor from the other order is refused");
  assert.doesNotMatch(opposite.body, /north|watermark|stack/i);
  const ascending = json(await get("/api/audit/history?limit=3"));
  assert.ok(ascending.items[0].sequence < ascending.items[1].sequence, "the API default stays oldest first");

  const exported = await get("/api/audit/export?format=json&action=patient.update", TOKENS.auditExport);
  assert.equal(exported.status, 200);
  const sequences = json(exported).events.map((e) => e.sequence);
  assert.deepEqual(sequences, [...sequences].sort((a, b) => a - b), "export is unchanged: ascending sequence order");
  assert.equal((await get("/api/audit/export?format=json&order=desc", TOKENS.auditExport)).status, 400);

  const reads = await writer.listAuditEvents({ action: "audit_history_read", limit: 1000 });
  assert.ok(reads.length >= 3 && reads.every((r) => r.actor.id === "auditor" && r.outcome === "success"), "every page read is durably self-audited");
  assert.doesNotMatch(server.output(), /555-037-0099|Synthetic Pet/, "process output names no records");
});
