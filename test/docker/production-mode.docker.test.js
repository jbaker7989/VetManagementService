// #190 SEC-03a Docker acceptance: the image defaults to production and refuses to start without staff identity;
// local Compose is explicitly development; the deploy Compose file pins production.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const runId = `vet-agent-mode-${process.pid}-${randomBytes(4).toString("hex")}`;
const image = `${runId}:mode`;
const hasDaemon = spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
const VARIABLES = ["VET_CLINIC_ID", "VET_OIDC_ISSUER", "VET_OIDC_CLIENT_ID", "VET_OIDC_REDIRECT_URI", "VET_STAFF_MEMBERS"];

function docker(args, options = {}) {
  return execFileSync("docker", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options });
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const network = ["-e", "HOST=0.0.0.0", "-e", "ALLOW_PUBLIC_BIND=true", "-e", "ALLOWED_ORIGINS=http://127.0.0.1:3000"];

if (!hasDaemon) console.log("SKIP Docker production-mode tier: docker info failed; no usable Docker daemon is available.");

test("#190 Docker: the image runs in production by default and refuses to start without staff identity", { skip: !hasDaemon, timeout: 600000 }, async (t) => {
  const names = [];
  t.after(() => {
    for (const name of names) spawnSync("docker", ["rm", "-f", "-v", name], { stdio: "ignore" });
    spawnSync("docker", ["image", "rm", "-f", image], { stdio: "ignore" });
  });
  docker(["build", "--label", `vet-agent-test=${runId}`, "-t", image, "."]);
  const env = JSON.parse(docker(["image", "inspect", "--format", "{{json .Config.Env}}", image]));
  assert.ok(env.includes("VET_MODE=production"), `image Env: ${env.filter((entry) => entry.startsWith("VET_")).join(",")}`);

  // Production default, no identity: the container exits on its own, non-zero, naming every missing variable.
  const refusedName = `${runId}-refused`;
  names.push(refusedName);
  const refused = spawnSync("docker", ["run", "--name", refusedName, "--label", `vet-agent-test=${runId}`, ...network,
    "-e", "VET_OIDC_CLIENT_SECRET=s3cr3t-docker-value", image], { cwd: root, encoding: "utf8", timeout: 120000 });
  assert.notEqual(refused.status, 0, "the production image must not start without staff identity");
  assert.equal(refused.signal, null, "the container exited on its own");
  const output = `${refused.stdout}${refused.stderr}`;
  for (const name of VARIABLES) assert.match(output, new RegExp(name), name);
  assert.doesNotMatch(output, /running at/);
  assert.ok(!output.includes("s3cr3t-docker-value"), "values are never printed");

  // An unknown mode is refused the same way, without echoing the value.
  const unknown = spawnSync("docker", ["run", "--rm", "--label", `vet-agent-test=${runId}`, ...network, "-e", "VET_MODE=prod-ish-value", image],
    { cwd: root, encoding: "utf8", timeout: 120000 });
  assert.notEqual(unknown.status, 0);
  assert.match(`${unknown.stdout}${unknown.stderr}`, /VET_MODE must be development or production/);
  assert.ok(!`${unknown.stdout}${unknown.stderr}`.includes("prod-ish-value"));

  // Explicit development mode starts, warns loudly and answers liveness.
  const devName = `${runId}-dev`;
  names.push(devName);
  docker(["run", "-d", "--name", devName, "--label", `vet-agent-test=${runId}`, ...network, "-e", "VET_MODE=development", image]);
  let logs = "";
  for (let attempt = 0; attempt < 60 && !/running at/.test(logs); attempt++) {
    await sleep(1000);
    logs = spawnSync("docker", ["logs", devName], { encoding: "utf8" });
    logs = `${logs.stdout}${logs.stderr}`;
  }
  assert.match(logs, /running at/, logs);
  assert.match(logs, /VetScribe is running in DEVELOPMENT mode: not for real clinic data/);
  const live = docker(["exec", devName, "node", "-e", "fetch('http://127.0.0.1:3000/livez').then(r=>console.log(r.status))"]).trim();
  assert.equal(live, "200");
});

function composeConfig(file, env = {}) {
  const result = spawnSync("docker", ["compose", "-f", file, "config", "--format", "json"], {
    cwd: path.dirname(file), encoding: "utf8",
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(VET_|IMAGE_)/.test(key))), ...env },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).services.app.environment;
}

test("#190 Docker: local Compose is explicitly development and the deploy Compose file defaults to production", { skip: !hasDaemon }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-mode-compose-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const name of ["docker-compose.yml", "docker-compose.deploy.yml"]) {
    await writeFile(path.join(dir, name), await readFile(path.join(root, name), "utf8"));
  }
  await writeFile(path.join(dir, ".env"), "");
  assert.equal(composeConfig(path.join(dir, "docker-compose.yml")).VET_MODE, "development");
  const image = { IMAGE_REPO: "owner/repo", IMAGE_TAG: "sha-abc1234" };
  const deployFile = path.join(dir, "docker-compose.deploy.yml");
  // Unset: production. The deploy workflow writes vars.VET_MODE into the VM's .env (development refused for the
  // production environment there); an unknown value reaches the app, which refuses to start (image test above).
  assert.equal(composeConfig(deployFile, image).VET_MODE, "production");
  await writeFile(path.join(dir, ".env"), "VET_MODE=development\n");
  assert.equal(composeConfig(deployFile, image).VET_MODE, "development", "the VM .env sets the mode (staging)");
  await writeFile(path.join(dir, ".env"), "VET_MODE=production\n");
  assert.equal(composeConfig(deployFile, image).VET_MODE, "production");
});

// The deploy workflow's "settings" run block (same extraction rule as test/workflows.test.js).
function settingsStep(source) {
  const lines = source.split(/\r?\n/);
  const index = lines.findIndex((line) => line.trim() === "- id: settings");
  const runIndex = lines.findIndex((line, i) => i > index && /^\s+run:/.test(line));
  const indent = lines[runIndex].match(/^\s*/)[0].length;
  const body = [];
  for (let cursor = runIndex + 1; cursor < lines.length; cursor++) {
    if (lines[cursor].trim() && lines[cursor].match(/^\s*/)[0].length <= indent) break;
    body.push(lines[cursor].slice(Math.min(indent + 2, lines[cursor].length)));
  }
  return body.join("\n");
}

// N4 (Codex pass 3): after the real deploy settings step, real Compose resolves the intended mode for every old line form.
test("#190 Docker: after the deploy settings step, Compose resolves production when vars.VET_MODE is unset, for every old .env form", { skip: !hasDaemon, timeout: 300000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-mode-forms-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  const vm = path.join(dir, "vm", "vet-agent");
  await mkdir(bin, { recursive: true });
  await mkdir(vm, { recursive: true });
  // Like a remote login: fresh environment, joined command; scp copies into the VM home.
  await writeFile(path.join(bin, "ssh"), '#!/usr/bin/env bash\nshift\ncd "$VM_HOME" && exec env -i PATH="$PATH" HOME="$HOME" bash -c "$*"\n', { mode: 0o755 });
  await writeFile(path.join(bin, "scp"), '#!/usr/bin/env bash\ncp "$1" "$VM_HOME/${2#target:}"\n', { mode: 0o755 });
  await writeFile(path.join(vm, "docker-compose.deploy.yml"), await readFile(path.join(root, "docker-compose.deploy.yml"), "utf8"));
  const script = settingsStep(await readFile(path.join(root, ".github/workflows/deploy.yml"), "utf8"));
  const forms = ["VET_MODE=development", "export VET_MODE=development", "  VET_MODE=development", "VET_MODE = development",
    'VET_MODE="development"', "VET_MODE: development", "VET_MODE=development # old", 'export  VET_MODE = "development"',
    // N6: a UTF-8 byte-order mark before the first line, and CRLF line endings.
    "\ufeffVET_MODE=development", "\ufeffexport VET_MODE=development", "VET_MODE=development\r", "export VET_MODE = development\r"];
  const results = [];
  for (const form of forms) {
    for (const [mode, expected] of [["", "production"], ["development", "development"], ["production", "production"]]) {
      await writeFile(path.join(vm, ".env"), `${form}\nOPENROUTER_API_KEY=placeholder\n`, { mode: 0o600 });
      const settings = spawnSync("bash", ["-c", script], { cwd: root, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`,
        IMAGE_REPO: "owner/repo", IMAGE_TAG: "sha-abc1234",
        VM_HOME: path.dirname(vm), VET_CLINIC_LOCATION: "Clinic, 1 Main St", VET_AGENT_PROVIDER: "openrouter", VET_AGENT_MODEL: "m", VET_MODE: mode } });
      assert.equal(settings.status, 0, settings.stderr);
      const resolved = composeConfig(path.join(vm, "docker-compose.deploy.yml"), { IMAGE_REPO: "owner/repo", IMAGE_TAG: "sha-abc1234" }).VET_MODE;
      if (resolved !== expected) results.push(`${JSON.stringify(form)} with ${mode || "unset"}: ${resolved}`);
    }
  }
  assert.deepEqual(results, []);
});
