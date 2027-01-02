import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { args, firstCaller, secondCaller, sessionId } from "./helpers/sessionlessTracker.js";
import { devServerEnv } from "./helpers/serverEnv.js";

const server = fileURLToPath(new URL("../server.js", import.meta.url));
const preload = fileURLToPath(new URL("./helpers/sessionlessTrackerPreload.js", import.meta.url));
const scrapeToken = "synthetic-tracker-300-scrape-credential";

async function freePort() {
  const listener = net.createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

test("#300 e2e AC1/AC2/AC3: a running server isolates sessionless callers and exposes value-free tracker metrics", { timeout: 30_000 }, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-300-e2e-"));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["--import", preload, server], {
    cwd: directory, stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: devServerEnv({
      PATH: process.env.PATH, HOME: directory, PI_CODING_AGENT_DIR: directory, NODE_ENV: "test",
      HOST: "127.0.0.1", PORT: String(port), VET_DATA_DIR: directory, VET_METRICS_ENABLED: "true",
      VET_API_CLIENTS: JSON.stringify([{ id: "scraper", sha256: createHash("sha256").update(scrapeToken).digest("hex"), permissions: ["metrics-read"] }]),
    }),
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const stopped = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await stopped;
    }
    await rm(directory, { recursive: true, force: true });
  });
  const stdout = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const consumeUntil = async (matches) => {
    const entries = [];
    for (;;) {
      const { value: line, done } = await stdout.next();
      assert.ok(!done, `server stdout closed before the requested event\n${stderr}`);
      if (matches(line)) return entries;
      if (line.startsWith("{")) entries.push(JSON.parse(line));
    }
  };
  await consumeUntil((line) => line.endsWith(`running at ${url}`));
  const inject = async (phase) => {
    await new Promise((resolve, reject) => child.send({ phase }, (error) => error ? reject(error) : resolve()));
    return consumeUntil((line) => line === JSON.stringify({ trackerFixturePhase: phase }));
  };
  const scrape = async (keys) => {
    const response = await fetch(`${url}/api/metrics`, { headers: { Authorization: `Bearer ${scrapeToken}` } });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    assert.match(text, new RegExp(`^vet_audit_tracker_keys ${keys}$`, "m"));
    assert.deepEqual(text.split("\n").filter((line) => line.startsWith("vet_audit_tracker_evictions_total")),
      ['vet_audit_tracker_evictions_total{reason="expired"} 0', 'vet_audit_tracker_evictions_total{reason="capacity"} 0']);
    for (const identity of [firstCaller.actor.id, secondCaller.actor.id, sessionId]) assert.ok(!text.includes(identity));
  };

  const split = await inject("split");
  assert.equal(split.filter(({ event }) => event === "tool_call").length, 21);
  assert.deepEqual(split.filter(({ level }) => level === "alert"), []);
  await scrape(2);

  const heavy = await inject("heavy");
  assert.equal(heavy.filter(({ event, sessionId: id }) => event === "tool_call" && id === sessionId).length, 1);
  assert.deepEqual(heavy.filter(({ level }) => level === "alert").map(({ event, actor, sessionId: id }) => [event, actor.id, id]),
    [["bulk_reads", firstCaller.actor.id, undefined]]);
  assert.ok(!JSON.stringify([...split, ...heavy]).includes(args.name));
  await scrape(3);
});
