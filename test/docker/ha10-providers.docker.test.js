// #214 HA-10 Docker acceptance: the image starts with VET_AGENT_MODELS set, a malformed list stops startup, and with
// every configured provider down (pi's providers pointed at a closed port on the container's own loopback, so no
// request leaves the container) chat answers with the unavailable message while /health stays ready.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { stubModelsJson } from "../helpers/stubProvider.js";
import { readFileSync } from "node:fs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// The CI docker job runs without host node_modules, so this file imports no app code: it reads the
// user-facing message from the source instead, keeping lib/agents/providerPool.js the single definition.
const PROVIDER_UNAVAILABLE_MESSAGE = readFileSync(path.join(root, "lib/agents/providerPool.js"), "utf8")
  .match(/export const PROVIDER_UNAVAILABLE_MESSAGE = "([^"]+)";/)?.[1];
if (!PROVIDER_UNAVAILABLE_MESSAGE) throw new Error("PROVIDER_UNAVAILABLE_MESSAGE not found in lib/agents/providerPool.js");
const runId = `vet-agent-ha10-${process.pid}-${randomBytes(4).toString("hex")}`;
const image = `${runId}:ha10`;
const hasDaemon = spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
const docker = (args) => execFileSync("docker", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const base = ["--label", `vet-agent-test=${runId}`, "-e", "HOST=0.0.0.0", "-e", "ALLOW_PUBLIC_BIND=true", "-e", "ALLOWED_ORIGINS=http://127.0.0.1:3000",
  "-e", "VET_MODE=development", "-e", "PI_CODING_AGENT_DIR=/tmp/pi", "-e", "VET_AGENT_STALL_TIMEOUT_MS=2000"];

// Runs inside the container: session, one chat turn, then /health. Prints one JSON line.
const PROBE = `
const h = { Origin: "http://127.0.0.1:3000", "X-Requested-With": "vet-agent", "Content-Type": "application/json" };
const u = "http://127.0.0.1:3000";
const s = await (await fetch(u + "/api/session", { method: "POST", headers: h, body: "{}" })).json();
const chat = await (await fetch(u + "/api/chat", { method: "POST", headers: h, body: JSON.stringify({ sessionId: s.sessionId, message: "hello" }) })).text();
const health = await fetch(u + "/health");
console.log(JSON.stringify({ chat, health: health.status }));`;

if (!hasDaemon) console.log("SKIP Docker HA-10 tier: docker info failed; no usable Docker daemon is available.");

test("HA-10 Docker: starts with VET_AGENT_MODELS; all providers down gives the unavailable message and /health stays ready", { skip: !hasDaemon, timeout: 600000 }, async (t) => {
  const names = [];
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-214-docker-"));
  t.after(async () => {
    for (const name of names) spawnSync("docker", ["rm", "-f", "-v", name], { stdio: "ignore" });
    spawnSync("docker", ["image", "rm", "-f", image], { stdio: "ignore" });
    await rm(directory, { recursive: true, force: true });
  });
  docker(["build", "--label", `vet-agent-test=${runId}`, "-t", image, "."]);

  const typo = spawnSync("docker", ["run", "--rm", ...base, "-e", "VET_AGENT_MODELS=openrouter/a,openai", image], { cwd: root, encoding: "utf8", timeout: 120000 });
  assert.notEqual(typo.status, 0, "a malformed model list stops startup");
  assert.match(`${typo.stdout}${typo.stderr}`, /VET_AGENT_MODELS/);

  const models = path.join(directory, "models.json");
  await writeFile(models, JSON.stringify(stubModelsJson({ primary: "http://127.0.0.1:9/v1", failover: "http://127.0.0.1:9/v1" })));
  const name = `${runId}-up`;
  names.push(name);
  docker(["create", "--name", name, ...base, "-e", "VET_AGENT_MODELS=openrouter/stub/primary,openai/stub-failover", image]);
  docker(["cp", models, `${name}:/tmp/pi-models.json`]);
  docker(["start", name]);
  let logs = "";
  for (let attempt = 0; attempt < 60 && !/running at/.test(logs); attempt++) { await sleep(1000); logs = spawnSync("docker", ["logs", name], { encoding: "utf8" }).stdout ?? ""; }
  assert.match(logs, /running at/, logs);
  docker(["exec", "-u", "0", name, "sh", "-c", "mkdir -p /tmp/pi && cp /tmp/pi-models.json /tmp/pi/models.json && chmod -R a+rwX /tmp/pi"]); // pi keeps its credential store there
  const result = JSON.parse(docker(["exec", name, "node", "--input-type=module", "-e", PROBE]).trim().split("\n").at(-1));
  const events = result.chat.trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(events.filter((e) => e.type === "error").map((e) => e.message), [PROVIDER_UNAVAILABLE_MESSAGE], result.chat);
  assert.equal(result.health, 200, "readiness does not depend on a model provider");
  const after = spawnSync("docker", ["logs", name], { encoding: "utf8" });
  assert.match(`${after.stdout}${after.stderr}`, /all providers down/);
});
