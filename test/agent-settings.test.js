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
  const source = await readFile(path.join(ROOT, "lib/agentSession.js"), "utf8");
  const loaders = source.match(/new DefaultResourceLoader\(\{[^]*?\}\)/g) ?? [];
  const sessions = source.match(/createAgentSession\(\{[^]*?\}\)/g) ?? [];
  assert.ok(loaders.length && sessions.length, "lib/agentSession.js");
  for (const call of [...loaders, ...sessions]) assert.match(call, /settingsManager/, `lib/agentSession.js: ${call.slice(0, 40)}`);

  // #163: the specialist session, checked by behaviour through its construction seam, on the production path (no named
  // model) and the isolated evaluation path: pi's session and resource loader both get the in-memory settings manager.
  // A child process with a disposable HOME and pi agent directory, under the write recorder: the production path's
  // default ModelRuntime stores land there, never in the operator's ~/.pi.
  const home = await mkdtemp(path.join(os.tmpdir(), "vet-agent-settings-home-"));
  const record = `${home}.ndjson`;
  try {
    const script = `
      const { createSpecialistSession } = await import("./lib/agents/specialistSession.js");
      const { registerSyntheticProvider, SYNTHETIC_MODEL } = await import("./lib/eval/synthetic.js");
      const answer = [{ content: [{ type: "text", text: "{}" }] }];
      const out = [];
      for (const [name, options] of [["production", {}], ["evaluation", { model: SYNTHETIC_MODEL, env: {}, prepareRuntime: (runtime) => registerSyntheticProvider(runtime, answer) }]]) {
        let seen;
        try { await createSpecialistSession("triage", { ...options, agentSessionFactory: async (args) => { seen = args; throw new Error("stop"); } }); } catch {}
        out.push([name, seen?.settingsManager?.storage?.constructor?.name ?? null, Boolean(seen) && seen.resourceLoader.settingsManager === seen.settingsManager]);
      }
      console.log(JSON.stringify(out));`;
    const run = spawnSync(process.execPath, ["--import", PRELOAD, "--input-type=module", "-e", script], {
      cwd: ROOT, encoding: "utf8", env: { ...process.env, VET_FS_RECORD: record, HOME: home, PI_CODING_AGENT_DIR: path.join(home, ".pi", "agent") },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout.trim().split("\n").at(-1)), [["production", "InMemorySettingsStorage", true], ["evaluation", "InMemorySettingsStorage", true]]);
    const writes = (await readFile(record, "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line).path);
    const operatorHome = os.homedir();
    assert.deepEqual(writes.filter((target) => target.startsWith(operatorHome + path.sep) && !target.startsWith(os.tmpdir()) && !target.startsWith(ROOT)), [], "no operator-home writes");
    assert.deepEqual(writes.filter((target) => target.startsWith(path.join(ROOT, "agent-home"))), [], "nothing beside the reviewed settings");
  } finally { await rm(home, { recursive: true, force: true }); await rm(record, { force: true }); }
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
