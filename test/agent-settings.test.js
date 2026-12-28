// Round 19 validation F1 (#144): Pi's file settings storage takes a proper-lockfile lock beside agent-home/settings.json
// on every read, so each chat wrote agent-home/settings.json.lock in the repository. The service reads the reviewed
// settings once and hands Pi an in-memory manager, so sessions get the same settings and never write beside them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PRELOAD = new URL("./helpers/fsWriteRecorder.js", import.meta.url).href;
const SETTINGS = { defaultProjectTrust: "never", thinkingLevel: "low", steeringMode: "one-at-a-time", autoCompact: true };

async function agentDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-agent-settings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, "settings.json"), JSON.stringify(SETTINGS));
  return dir;
}

test("F1 unit: the agent settings manager serves the reviewed file and never locks or rewrites it", async (t) => {
  const { agentSettingsManager } = await import("../lib/agentSettings.js");
  const { SettingsManager } = await import("@earendil-works/pi-coding-agent");
  const dir = await agentDir(t);
  const manager = agentSettingsManager(dir);
  assert.deepEqual(manager.getGlobalSettings(), SETTINGS);
  assert.equal(manager.getSteeringMode(), "one-at-a-time");
  assert.deepEqual(await readdir(dir), ["settings.json"]);
  // Same effective settings as Pi's own file manager (which is what takes the lock).
  const file = SettingsManager.create(dir, dir);
  assert.deepEqual(manager.getGlobalSettings(), file.getGlobalSettings());
  assert.equal(manager.getSteeringMode(), file.getSteeringMode());
  assert.equal(manager.getFollowUpMode(), file.getFollowUpMode());
  manager.setDefaultThinkingLevel("high");
  await manager.flush?.();
  await manager.reload();
  assert.deepEqual(await readdir(dir), ["settings.json"]);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, "settings.json"), "utf8")), SETTINGS);
});

test("F1 unit: the clinic and specialist sessions use the in-memory manager", async () => {
  for (const file of ["lib/agentSession.js", "lib/agents/specialistSession.js"]) {
    const source = await readFile(path.join(ROOT, file), "utf8");
    const loaders = source.match(/new DefaultResourceLoader\(\{[^]*?\}\)/g) ?? [];
    const sessions = source.match(/createAgentSession\(\{[^]*?\}\)/g) ?? [];
    assert.ok(loaders.length && sessions.length, file);
    for (const call of [...loaders, ...sessions]) assert.match(call, /settingsManager/, `${file}: ${call.slice(0, 40)}`);
  }
});

test("F1 integration: a real Pi loader and session under the write recorder touch nothing in the agent directory", async (t) => {
  const dir = await agentDir(t);
  const record = path.join(dir, "..", `${path.basename(dir)}.ndjson`);
  t.after(() => rm(record, { force: true }));
  const script = `
    const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager } = await import("@earendil-works/pi-coding-agent");
    const { agentSettingsManager } = await import(${JSON.stringify(new URL("../lib/agentSettings.js", import.meta.url).href)});
    const dir = ${JSON.stringify(dir)};
    const settingsManager = agentSettingsManager(dir);
    const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, noContextFiles: true, settingsManager,
      skillsOverride: () => ({ skills: [], diagnostics: [] }) });
    await loader.reload();
    const { session } = await createAgentSession({ cwd: dir, agentDir: dir, settingsManager, resourceLoader: loader,
      modelRuntime: await ModelRuntime.create({ agentDir: dir }), sessionManager: SessionManager.inMemory(dir), tools: [], noTools: "all" });
    session.dispose();
  `;
  const run = spawnSync(process.execPath, ["--import", PRELOAD, "--input-type=module", "-e", script], {
    cwd: ROOT, encoding: "utf8", env: { ...process.env, VET_FS_RECORD: record, HOME: dir, PI_CODING_AGENT_DIR: dir },
  });
  assert.equal(run.status, 0, run.stderr);
  const writes = (await readFile(record, "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line).path);
  // ModelRuntime keeps its own auth and model stores in its agent directory (~/.pi/agent in service); only settings matter here.
  assert.deepEqual(writes.filter((target) => target.startsWith(path.join(dir, "settings.json"))), []);
  assert.deepEqual((await readdir(dir)).filter((name) => name.endsWith(".lock")), []);
});
