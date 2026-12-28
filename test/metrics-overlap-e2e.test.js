// #237 end-to-end: the normal system entry point (a spawned `node server.js` on a real clinic volume) with metrics on.
// A test-only `--import` hook (helpers/held-read-hooks.js) holds each clinic authority read for a fixed time while a
// hold file exists, standing in for a slow but healthy datastore. Two simultaneous scrapes with the metrics-read
// credential meet on the same in-flight reads: both answer 200 with every source up and the clinic gauges, and
// together they start fewer reads than two separate scrapes would. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createDurableState } from "../lib/durableState.js";
import { createTempStore } from "./helpers/app.js";
import { call, clinicEnv, machine, sha256 } from "./helpers/audit-history.js";
import { devServerEnv } from "./helpers/serverEnv.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOOKS = path.join(ROOT, "test/helpers/held-read-hooks.js");
const METRICS_TOKEN = "metricsScrapeSynthetic_0123456789abcdef";
const HOLD_MS = 1500;
const sample = (text, line) => { const m = new RegExp(`^${line.replace(/[{}()[\]|.+*?^$\\]/g, "\\$&")} (\\S+)$`, "m").exec(text); return m ? Number(m[1]) : undefined; };
const up = (text, source) => sample(text, `vet_metrics_source_up{source="${source}"}`);

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startServer(t, dataDir, extra) {
  const port = await freePort();
  const env = devServerEnv({ PATH: process.env.PATH, HOME: process.env.HOME, VET_DATA_DIR: dataDir, ...clinicEnv(), HOST: "127.0.0.1", PORT: String(port), ...extra });
  const child = spawn(process.execPath, ["--import", HOOKS, path.join(ROOT, "server.js")], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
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

// The clinic gauges a healthy scrape of the seeded volume carries.
function assertHealthy(text, name) {
  for (const source of ["clinic_binding", "approvals", "jobs", "snapshots"]) assert.equal(up(text, source), 1, `${name}: ${source} up`);
  assert.equal(sample(text, "vet_approval_queue_depth"), 1, `${name}: approval queue`);
  assert.ok(sample(text, "vet_approval_queue_oldest_age_seconds") >= 120, `${name}: oldest proposal age`);
  assert.equal(sample(text, 'vet_agent_jobs{state="queued"}'), 1, `${name}: queued job`);
  assert.ok(sample(text, "vet_snapshot_age_seconds") >= 0, `${name}: snapshot age`);
}

test("237 e2e AC1/AC3: two simultaneous authenticated scrapes of a spawned server share held reads and both carry the clinic gauges", { timeout: 90_000 }, async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const state = createDurableState({ authority: temp.store.authority });
  const at = Date.now();
  await state.put("pending_approvals", { id: "syn-proposal-237", owner: "syn-session-237", ttlMs: 3_600_000,
    data: { tool: "upsert_patient", params: { id: "SYN-PATIENT-237" }, proposedAt: at - 120_000 } });
  await state.put("agent_jobs", { id: "job-syn-237", owner: "open", ttlMs: 3_600_000,
    data: { agentId: "visit-summary", event: "visit.closed", visitId: "SYN-VISIT-237", status: "queued", attempts: 0, queuedAt: at, nextAt: at + 3_600_000 } });
  await temp.store.snapshot("scheduled");
  await temp.store.close?.();

  const hold = path.join(temp.directory, "hold-reads");
  const reads = async () => { try { return (await readFile(`${hold}.reads`, "utf8")).split("\n").filter(Boolean).length; } catch { return 0; } };
  const server = await startServer(t, path.dirname(temp.patientsPath), {
    VET_METRICS_ENABLED: "true",
    VET_METRICS_SOURCE_TIMEOUT_MS: "15000",
    VET_API_CLIENTS: JSON.stringify([{ id: "scraper", sha256: sha256(METRICS_TOKEN), permissions: ["metrics-read"] }]),
    VET_TEST_READ_HOLD_FILE: hold,
    VET_TEST_READ_HOLD_MS: String(HOLD_MS),
  });
  const scrape = async () => {
    const response = await call(server.base, "/api/metrics", { headers: machine(METRICS_TOKEN) });
    assert.equal(response.status, 200, response.body);
    return response.body;
  };

  // Not held: the clinic binding is verified and cached, and the volume reports its gauges.
  assertHealthy(await scrape(), "warm-up scrape");

  // Held, one scrape alone: how many clinic reads one scrape starts while the datastore is slow.
  await writeFile(hold, "");
  assertHealthy(await scrape(), "single held scrape");
  const perScrape = await reads();
  assert.ok(perScrape >= 3, `one scrape held its approvals, jobs and snapshots reads (${perScrape})`);
  await rm(`${hold}.reads`, { force: true });

  // Held, two simultaneous scrapes: both wait on the same in-flight reads and both report the clinic healthy.
  const started = Date.now();
  const [first, second] = await Promise.all([scrape(), scrape()]);
  const elapsed = Date.now() - started;
  await rm(hold, { force: true });
  assertHealthy(first, "simultaneous scrape 1");
  assertHealthy(second, "simultaneous scrape 2");
  assert.ok(elapsed >= HOLD_MS, `the scrapes waited for the held reads (${elapsed} ms)`);
  const together = await reads();
  assert.ok(together < 2 * perScrape, `the overlapping scrapes shared their reads (${together} held reads; one scrape alone holds ${perScrape})`);
  assert.doesNotMatch(server.output(), /metricsScrapeSynthetic/);
});
