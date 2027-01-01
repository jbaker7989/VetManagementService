import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workflowDir = path.join(root, ".github/workflows");
const workflows = Object.fromEntries(await Promise.all(
  ["ci", "cd", "deploy", "production"].map(async (name) => [
    name,
    await readFile(path.join(workflowDir, `${name}.yml`), "utf8"),
  ]),
));

// Small indentation-aware reader for the subset we assert: top-level keys, jobs, and run blocks.
function section(source, key, indent = 0) {
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex((line) => new RegExp(`^${" ".repeat(indent)}${key}:`).test(line));
  if (start < 0) return "";
  const result = [lines[start]];
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index];
    if (line.trim() && !line.startsWith(" ".repeat(indent + 1)) && !line.startsWith("\t")) break;
    result.push(line);
  }
  return result.join("\n");
}

function jobNames(source) {
  return [...section(source, "jobs").matchAll(/^  ([A-Za-z0-9_-]+):\s*$/gm)].map((match) => match[1]);
}

function runBlocks(source) {
  const lines = source.split(/\r?\n/);
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^(\s*)run:\s*[|>]\s*$/);
    if (!match) continue;
    const indent = match[1].length;
    const body = [];
    while (i + 1 < lines.length && (!lines[i + 1].trim() || lines[i + 1].startsWith(" ".repeat(indent + 1)))) {
      body.push(lines[++i].slice(Math.min(indent + 2, lines[i].length)));
    }
    blocks.push(body.join("\n"));
  }
  return blocks;
}

// The deploy settings step verifies the VM's .env with real `docker compose config` (N6), so its tests need Docker.
const hasDocker = spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
const NO_DOCKER = "needs a Docker daemon for docker compose config";
const VM_IMAGE = { IMAGE_REPO: "owner/repo", IMAGE_TAG: "sha-1a2b3c4" };
// A stand-in VM. `ssh target CMD...` runs the joined command like a remote login shell: in VM_HOME, with a fresh
// environment (VM_LOGIN_VET_MODE, when set, is a VET_MODE the VM's own login environment exports). `scp FILE target:DIR`
// copies into VM_HOME. Fault injection on the VM (N7): VM_FAKE_SIGNAL makes `docker` send that signal to the remote
// shell while verification is pending; VM_FAKE_DOCKER_FAIL makes `docker` fail; VM_FAKE_MV_FAIL makes `mv` fail.
// N8: VM_LOGIN_COMPOSE_ENV_FILES / VM_LOGIN_COMPOSE_DISABLE_ENV_FILE are Compose variables the VM login exports, and
// VM_FAKE_UP_RECORD makes `docker ... up` record (in that file) the VET_MODE the same invocation resolves, instead of
// starting containers. N9: VM_FAKE_SED_FAIL makes `sed` exit 74 when it reads .env (the normalisation);
// VM_FAKE_GREP_EMPTY makes `grep` print nothing (exit 1).
const which = (name) => spawnSync("bash", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim() || name;
const REAL_DOCKER = which("docker");
const REAL_SED = which("sed");
const REAL_GREP = which("grep");
async function writeVmFakes(bin) {
  const pass = ["VM_FAKE_SIGNAL", "VM_FAKE_DOCKER_FAIL", "VM_FAKE_MV_FAIL", "VM_FAKE_UP_RECORD", "VM_FAKE_SED_FAIL", "VM_FAKE_GREP_EMPTY"]
    .map((name) => `\${${name}:+${name}="$${name}"}`).join(" ");
  const login = [["VM_LOGIN_VET_MODE", "VET_MODE"], ["VM_LOGIN_COMPOSE_ENV_FILES", "COMPOSE_ENV_FILES"],
    ["VM_LOGIN_COMPOSE_DISABLE_ENV_FILE", "COMPOSE_DISABLE_ENV_FILE"]].map(([from, to]) => `\${${from}:+${to}="$${from}"}`).join(" ");
  await writeFile(path.join(bin, "ssh"), `#!/usr/bin/env bash\nshift\ncd "$VM_HOME" && exec env -i PATH="$PATH" HOME="$HOME" VM_SHELL_PID=$$ ${login} ${pass} bash -c "$*"\n`, { mode: 0o755 });
  await writeFile(path.join(bin, "scp"), '#!/usr/bin/env bash\ncp "$1" "$VM_HOME/${2#target:}"\n', { mode: 0o755 });
  await writeFile(path.join(bin, "docker"), `#!/usr/bin/env bash
if [ -n "\${VM_FAKE_SIGNAL:-}" ]; then kill -s "$VM_FAKE_SIGNAL" "$VM_SHELL_PID"; sleep 1; fi
if [ -n "\${VM_FAKE_DOCKER_FAIL:-}" ]; then exit 1; fi
if [ -n "\${VM_FAKE_UP_RECORD:-}" ]; then
  [ "$1" = ps ] && exit 0
  args=()
  for arg in "$@"; do [ "$arg" = up ] && break; args+=("$arg"); done
  if [ "\${#args[@]}" -lt "$#" ]; then
    ${JSON.stringify(REAL_DOCKER)} "\${args[@]}" config --format json app 2>/dev/null |
      ${JSON.stringify(REAL_SED)} -n 's/^ *"VET_MODE": "\\([a-z]*\\)",\\{0,1\\}$/\\1/p' > "$VM_FAKE_UP_RECORD"
    exit 0
  fi
fi
exec ${JSON.stringify(REAL_DOCKER)} "$@"
`, { mode: 0o755 });
  await writeFile(path.join(bin, "mv"), `#!/usr/bin/env bash
if [ -n "\${VM_FAKE_MV_FAIL:-}" ]; then exit 1; fi
exec /bin/mv "$@"
`, { mode: 0o755 });
  await writeFile(path.join(bin, "sed"), `#!/usr/bin/env bash
if [ -n "\${VM_FAKE_SED_FAIL:-}" ] && [ "\${!#}" = .env ]; then exit 74; fi
exec ${JSON.stringify(REAL_SED)} "$@"
`, { mode: 0o755 });
  await writeFile(path.join(bin, "grep"), `#!/usr/bin/env bash
if [ -n "\${VM_FAKE_GREP_EMPTY:-}" ]; then cat > /dev/null; exit 1; fi
exec ${JSON.stringify(REAL_GREP)} "$@"
`, { mode: 0o755 });
}

// The run block of the step with this exact name (for steps without an id).
function namedStepRun(source, name) {
  const lines = source.split(/\r?\n/);
  const index = lines.findIndex((line) => line.trim() === `name: ${name}`);
  assert.notEqual(index, -1, `missing step ${name}`);
  const runIndex = lines.findIndex((line, i) => i > index && /^\s+run:\s*[|>]\s*$/.test(line));
  const indent = lines[runIndex].match(/^\s*/)[0].length;
  const body = [];
  for (let cursor = runIndex + 1; cursor < lines.length; cursor++) {
    if (lines[cursor].trim() && lines[cursor].match(/^\s*/)[0].length <= indent) break;
    body.push(lines[cursor].slice(Math.min(indent + 2, lines[cursor].length)));
  }
  return body.join("\n");
}

function stepRun(source, id) {
  const lines = source.split(/\r?\n/);
  const index = lines.findIndex((line) => line.trim() === `- id: ${id}`);
  assert.notEqual(index, -1, `missing step id ${id}`);
  const runIndex = lines.findIndex((line, lineIndex) => lineIndex > index && /^\s+run:/.test(line));
  assert.notEqual(runIndex, -1, `step ${id} has no multiline run block`);
  const inline = lines[runIndex].match(/^\s+run:\s*(.+)$/);
  if (inline && !/^[|>]$/.test(inline[1])) return inline[1];
  const indent = lines[runIndex].match(/^\s*/)[0].length;
  const body = [];
  for (let cursor = runIndex + 1; cursor < lines.length; cursor++) {
    if (lines[cursor].trim() && lines[cursor].match(/^\s*/)[0].length <= indent) break;
    body.push(lines[cursor].slice(Math.min(indent + 2, lines[cursor].length)));
  }
  return body.join("\n");
}

test("Story 4: CI triggers and required check names match the runbook", async () => {
  const ci = workflows.ci;
  const triggers = section(ci, "on");
  assert.match(triggers, /^  pull_request:\n    branches: \[main\]/m);
  assert.match(triggers, /^  workflow_call:/m);
  assert.doesNotMatch(triggers, /^  push:/m);
  assert.deepEqual(jobNames(ci).sort(), ["audit", "docker", "eval", "test"]);
  const runbook = await readFile(path.join(root, "docs/devops/production-runbook.md"), "utf8");
  const required = runbook.match(/selecting \*\*`([^`]+)`\*\*, \*\*`([^`]+)`\*\*, \*\*`([^`]+)`\*\* and \*\*`([^`]+)`\*\*/);
  assert.ok(required, "runbook must name the required branch protection checks");
  assert.deepEqual(required.slice(1).sort(), jobNames(ci).sort());
});

test('29: eval CI always replays and gates capped live mode on PR agent paths and a secret', () => {
  const body = section(workflows.ci, 'eval', 2);
  assert.match(body, /run: npm run test:eval -- --replay/);
  assert.match(body, /VET_EVAL_API_KEY: \$\{\{ secrets\.VET_EVAL_API_KEY \}\}/);
  assert.match(body, /if: github\.event_name == 'pull_request' && steps\.paths\.outputs\.agent == 'true' && env\.VET_EVAL_API_KEY != ''/);
  assert.match(body, /EVAL_MAX_CASES: 5/);
  for (const agentPath of ['lib/agentSession.js', 'lib/tools.js', 'lib/schema.js', 'agent-home/brain/']) assert.ok(body.includes(agentPath));
  assert.match(body, /fetch-depth: 0/);
  assert.match(body, /actions\/upload-artifact@v\d+/);
});

test("Story 4/5/6/9: workflow jobs have time limits and least-privilege permissions", () => {
  const missingTimeouts = [];
  const missingPermissions = [];
  for (const [name, source] of Object.entries(workflows)) {
    for (const job of jobNames(source)) {
      const body = section(source, job, 2);
      // Jobs that call a reusable workflow cannot set timeout-minutes; the called jobs carry their own.
      if (/^    uses:/m.test(body)) continue;
      if (!/^    timeout-minutes:\s*\d+/m.test(body)) missingTimeouts.push(`${name}.${job}`);
    }
    if (!/^  contents: read$/m.test(section(source, "permissions"))) missingPermissions.push(name);
    assert.doesNotMatch(source, /pull_request_target/);
    for (const [, uses] of source.matchAll(/^\s+-?\s*uses:\s*([^\s#]+)/gm)) {
      if (uses.startsWith("./")) continue;
      const ref = uses.slice(uses.lastIndexOf("@") + 1);
      assert.ok(/^(?:v\d+(?:\.\d+)*|[a-f0-9]{40})$/i.test(ref), `${name} action is not pinned: ${uses}`);
    }
  }
  assert.deepEqual(
    { missingTimeouts, missingPermissions },
    { missingTimeouts: [], missingPermissions: [] },
    "every job needs timeout-minutes and every workflow needs workflow-level contents: read",
  );
  const packagesWrite = [...Object.entries(workflows)].flatMap(([name, source]) =>
    [...source.matchAll(/^\s+packages:\s*write\s*$/gm)].map(() => name));
  assert.deepEqual(packagesWrite, ["cd"]);
  assert.match(section(workflows.cd, "publish", 2), /^      packages: write$/m);
});

test("#360 unit AC1: the CI test job has a finite 30-minute budget", () => {
  const job = section(workflows.ci, "test", 2);
  assert.match(job, /^    timeout-minutes: 30$/m);
});

test("#360 integration AC1–AC3: CI runs both bounded checks with PostgreSQL 16", () => {
  const job = section(workflows.ci, "test", 2);
  const postgres = section(section(job, "services", 4), "postgres", 6);
  const steps = section(job, "steps", 4);
  assert.match(postgres, /^        image: postgres:16$/m);
  assert.match(postgres, /--health-cmd "pg_isready -U postgres"/);
  assert.match(section(job, "env", 4), /^      VET_PG_TEST_URL: postgres:\/\/\S+@localhost:5432\/postgres$/m);
  assert.match(steps, /^          VET_PG_TEST_CONTAINER: \$\{\{ job\.services\.postgres\.id \}\}$/m);
  assert.doesNotMatch(job, /^\s+(?:if|continue-on-error):/m);

  const runs = [...steps.matchAll(/^\s+(?:- )?run: (.+)$/gm)].map(([, run]) => run);
  assert.deepEqual(runs, [
    "npm ci",
    "|",
    "timeout --verbose --kill-after=15s 22m npm run test:storage-guard",
    "timeout --verbose --kill-after=15s 240 bash scripts/compat-previous-release.sh",
  ]);
  assert.match(steps, /ALTER SYSTEM SET ssl = 'on'/);
});

test("#360 end-to-end AC2/AC3: CI commands distinguish timeout, assertion failure, and success", async (t) => {
  const job = section(workflows.ci, "test", 2);
  const commands = [...job.matchAll(/^        run: (.*(?:npm run test:storage-guard|bash scripts\/compat-previous-release\.sh))$/gm)]
    .map(([, run]) => run);
  assert.equal(commands.length, 2);

  const dir = await mkdtemp(path.join(os.tmpdir(), "ci-test-budget-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, "scripts"));
  const fixture = '#!/bin/sh\nif [ "$CHECK_RESULT" = hang ]; then exec sleep 30; fi\nexit "$CHECK_RESULT"\n';
  await writeFile(path.join(dir, "npm"), fixture, { mode: 0o755 });
  await writeFile(path.join(dir, "scripts", "compat-previous-release.sh"), fixture);

  for (const command of commands) {
    const run = (script, result) => spawnSync("bash", ["-e", "-o", "pipefail", "-c", script], {
      cwd: dir,
      env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, CHECK_RESULT: result },
      encoding: "utf8",
      timeout: 5000,
    });
    const diagnostic = /timeout: sending signal term/i;
    for (const code of [0, 1]) {
      const completed = run(command, String(code));
      assert.equal(completed.status, code, completed.stderr);
      assert.doesNotMatch(completed.stderr, diagnostic);
    }

    // Shorten only the deadline. Exercise the workflow's real timeout and shell.
    const short = command.replace(/^((?:timeout)(?: --\S+)*) \d+[ms]? /, (_, prefix) => `${prefix} 0.2s `);
    assert.notEqual(short, command, "the workflow command needs its own deadline");
    const exhausted = run(short, "hang");
    assert.equal(exhausted.status, 124, exhausted.stderr);
    assert.match(exhausted.stderr, diagnostic);
  }
});

test("Story 5: CD publishes expected tags, uses GITHUB_TOKEN, and stages main only", async () => {
  const cd = workflows.cd;
  assert.match(section(cd, "on"), /^  push:\n    branches: \[main\]\n    tags: \["v\*"\]/m);
  assert.match(section(cd, "publish", 2), /^    needs: ci$/m);
  assert.match(section(cd, "deploy-staging", 2), /^    needs: publish$/m);
  assert.match(section(cd, "deploy-staging", 2), /^    if: github\.ref == 'refs\/heads\/main'$/m);
  assert.match(cd, /password:\s*\$\{\{ secrets\.GITHUB_TOKEN \}\}/);
  assert.doesNotMatch(cd, /secrets\.(?!GITHUB_TOKEN)[A-Z0-9_]+/);
  const metadata = cd.split(/^          tags: \|\n/m)[1]?.split(/^      - id: build/m)[0] ?? "";
  assert.match(metadata, /type=sha,format=short/);
  assert.match(metadata, /type=raw,value=latest,enable=\{\{is_default_branch\}\}/);
  assert.match(metadata, /type=semver,pattern=\{\{version\}\}/);

  const script = stepRun(cd, "sha-tag");
  const output = await mkdtemp(path.join(os.tmpdir(), "devops-sha-output-"));
  try {
    const outputFile = path.join(output, "github-output");
    const result = spawnSync(process.env.BASH ?? "bash", ["-c", script], {
      encoding: "utf8",
      env: { ...process.env, TAGS: "ghcr.io/o/r:sha-abc1234\nghcr.io/o/r:latest", GITHUB_OUTPUT: outputFile },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(await readFile(outputFile, "utf8"), /^tag=sha-abc1234$/m);

    const semverOutput = path.join(output, "semver-output");
    const semver = spawnSync(process.env.BASH ?? "bash", ["-c", script], {
      encoding: "utf8",
      env: { ...process.env, TAGS: "ghcr.io/o/r:1.2.3\nghcr.io/o/r:1.2", GITHUB_OUTPUT: semverOutput },
    });
    assert.equal(semver.status, 0, semver.stderr);
    assert.match(await readFile(semverOutput, "utf8"), /^tag=$/m, "semver metadata currently yields an empty staging sha tag");
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});

test("Story 6/9: deploy scripts take untrusted values from environment and keep SSH host checking", () => {
  const deploy = workflows.deploy;
  for (const script of runBlocks(deploy)) assert.doesNotMatch(script, /\$\{\{[\s\S]*?\}\}/);
  for (const mapping of [
    "ENVIRONMENT: ${{ inputs.environment }}",
    "IMAGE_TAG: ${{ inputs.image-tag }}",
    "DEPLOY_HOST: ${{ vars.DEPLOY_HOST }}",
    "DEPLOY_USER: ${{ vars.DEPLOY_USER }}",
    "APP_URL: ${{ vars.APP_URL }}",
    "DEPLOY_SSH_KEY: ${{ secrets.DEPLOY_SSH_KEY }}",
    "DEPLOY_KNOWN_HOSTS: ${{ secrets.DEPLOY_KNOWN_HOSTS }}",
    "REGISTRY_TOKEN: ${{ secrets.GITHUB_TOKEN }}",
    "VET_CLINIC_LOCATION: ${{ vars.VET_CLINIC_LOCATION }}",
    "VET_AGENT_PROVIDER: ${{ vars.VET_AGENT_PROVIDER }}",
    "VET_AGENT_MODEL: ${{ vars.VET_AGENT_MODEL }}",
  ]) assert.ok(deploy.includes(mapping), `untrusted deploy value must be passed through env: ${mapping}`);
  assert.doesNotMatch(deploy, /StrictHostKeyChecking\s+no|UserKnownHostsFile=\/dev\/null/i);
  assert.match(deploy, /StrictHostKeyChecking yes/);
  assert.match(section(deploy, "deploy", 2), /concurrency:[\s\S]*?group: deploy-\$\{\{ inputs\.environment \}\}[\s\S]*?cancel-in-progress: false/);
  assert.match(section(workflows.production, "on"), /^  workflow_dispatch:/m);
  assert.doesNotMatch(section(workflows.production, "on"), /^  (?:push|schedule):/m);
  assert.match(workflows.production, /environment: production/);
});

test("Story 6: deploy target script validates its tag and reports configured state", async (t) => {
  const script = stepRun(workflows.deploy, "target");
  const dir = await mkdtemp(path.join(os.tmpdir(), "devops-deploy-script-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  async function execute(overrides = {}) {
    const output = path.join(dir, `out-${Math.random()}`);
    const envFile = path.join(dir, `env-${Math.random()}`);
    const env = {
      ...process.env,
      IMAGE_TAG: "sha-1a2b3c4",
      DEPLOY_HOST: "",
      DEPLOY_USER: "deploy",
      APP_URL: "https://clinic.internal",
      VET_CLINIC_LOCATION: "St. Mary's Vet Clinic, #4, 12 Main St, Springfield, IL",
      VET_AGENT_PROVIDER: "openrouter",
      VET_AGENT_MODEL: "minimax/minimax-m2.7",
      ENVIRONMENT: "staging",
      GITHUB_REPOSITORY: "Owner/Repo",
      GITHUB_OUTPUT: output,
      GITHUB_ENV: envFile,
      ...overrides,
    };
    const result = spawnSync(process.env.BASH ?? "bash", ["-c", script], { encoding: "utf8", env });
    return { result, output: await readFile(output, "utf8").catch(() => ""), env: await readFile(envFile, "utf8").catch(() => "") };
  }

  const skipped = await execute();
  assert.equal(skipped.result.status, 0, skipped.result.stderr);
  assert.match(skipped.result.stdout, /::notice title=Deploy skipped::/);
  assert.doesNotMatch(skipped.output, /configured=true/);
  for (const IMAGE_TAG of ["x; rm -rf /", "-bad", "", "a".repeat(129)]) {
    const invalid = await execute({ IMAGE_TAG });
    assert.notEqual(invalid.result.status, 0, `accepted invalid IMAGE_TAG ${IMAGE_TAG}`);
  }
  for (const IMAGE_TAG of ["sha-1a2b3c4", "1.2.3", "latest"]) {
    const valid = await execute({ IMAGE_TAG });
    assert.equal(valid.result.status, 0, `${IMAGE_TAG}: ${valid.result.stderr}`);
  }
  for (const missing of [
    { DEPLOY_USER: "" }, { APP_URL: "" }, { VET_CLINIC_LOCATION: "" }, { VET_AGENT_PROVIDER: "" }, { VET_AGENT_MODEL: "" },
    { VET_CLINIC_LOCATION: "Costs $HOME" }, { VET_CLINIC_LOCATION: 'Say "hi"' }, { VET_CLINIC_LOCATION: "back\\slash" },
    { VET_CLINIC_LOCATION: "two\nlines" }, { VET_CLINIC_LOCATION: "tab\there" }, { VET_CLINIC_LOCATION: "x".repeat(301) },
    { VET_AGENT_PROVIDER: "open router" }, { VET_AGENT_MODEL: "model;rm -rf /" },
  ]) {
    const invalid = await execute({ DEPLOY_HOST: "vm.example", ...missing });
    assert.notEqual(invalid.result.status, 0);
  }
  if (Number((spawnSync("bash", ["--version"], { encoding: "utf8" }).stdout.match(/version (\d+)/)?.[1] ?? "0")) < 4) {
    t.diagnostic("configured-case assertion not executed: lowercase expansion requires Bash 4+, this host provides Bash 3");
    return;
  }
  const configured = await execute({ DEPLOY_HOST: "vm.example" });
  assert.equal(configured.result.status, 0, configured.result.stderr);
  assert.doesNotMatch(configured.result.stdout, /::error::/, "apostrophes, commas and # are allowed in the location");
  assert.match(configured.output, /^configured=true$/m);
  assert.match(configured.env, /^IMAGE_REPO=owner\/repo$/m);
});

test("Deploy writes the app settings from the GitHub Environment into the VM's .env, replacing only those keys", { skip: !hasDocker && NO_DOCKER }, async (t) => {
  const script = stepRun(workflows.deploy, "settings");
  const dir = await mkdtemp(path.join(os.tmpdir(), "devops-deploy-settings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // A fake `ssh target ...` that runs the remote command in a stand-in VM home directory.
  const bin = path.join(dir, "bin");
  const vmHome = path.join(dir, "vm");
  await mkdir(bin, { recursive: true });
  await writeVmFakes(bin);
  const run = (overrides = {}) => spawnSync(process.env.BASH ?? "bash", ["-c", script], {
    cwd: root, encoding: "utf8",
    env: {
      ...process.env, PATH: `${bin}:${process.env.PATH}`, VM_HOME: vmHome, ...VM_IMAGE,
      VET_CLINIC_LOCATION: "St. Mary's Vet Clinic, #4, 12 Main St, Springfield, IL",
      VET_AGENT_PROVIDER: "openrouter", VET_AGENT_MODEL: "minimax/minimax-m2.7", ...overrides,
    },
  });

  await mkdir(vmHome, { recursive: true });
  const missing = run();
  assert.notEqual(missing.status, 0, "a VM without vet-agent/.env fails instead of creating one");
  assert.match(missing.stderr, /vet-agent\/\.env is missing/);

  const envPath = path.join(vmHome, "vet-agent", ".env");
  await mkdir(path.dirname(envPath), { recursive: true });
  await writeFile(envPath, "OPENROUTER_API_KEY=sk-test\nVET_AGENT_MODEL=old/model\n# note\nVET_CLINIC_ID=north\n", { mode: 0o600 });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const written = await readFile(envPath, "utf8");
  assert.equal(written, [
    "OPENROUTER_API_KEY=sk-test", "# note", "VET_CLINIC_ID=north",
    `VET_CLINIC_LOCATION="St. Mary's Vet Clinic, #4, 12 Main St, Springfield, IL"`,
    "VET_AGENT_PROVIDER=openrouter", "VET_AGENT_MODEL=minimax/minimax-m2.7", "",
  ].join("\n"));
  assert.equal((await stat(envPath)).mode & 0o777, 0o600, ".env stays private");

  const second = run({ VET_AGENT_MODEL: "anthropic/claude-sonnet-4.5" });
  assert.equal(second.status, 0, second.stderr);
  const rewritten = await readFile(envPath, "utf8");
  assert.equal(rewritten.match(/^VET_AGENT_MODEL=/gm).length, 1, "re-deploys replace, never duplicate");
  assert.match(rewritten, /^VET_AGENT_MODEL=anthropic\/claude-sonnet-4\.5$/m);
  assert.match(rewritten, /^OPENROUTER_API_KEY=sk-test$/m);
  assert.deepEqual((await readdir(path.dirname(envPath))).sort(), [".env", "docker-compose.deploy.yml"], "no temporary or backup file is left behind");
});

// #214 N1: vars.VET_AGENT_MODELS (the failover list) is optional. It is validated before SSH, travels like the other
// managed settings, replaces every Compose form of an old line, and an unset value writes none (the legacy pair serves).
test("#214 N1 deploy passes, validates and writes vars.VET_AGENT_MODELS; unset leaves the legacy pair", { skip: !hasDocker && NO_DOCKER }, async (t) => {
  const deploy = workflows.deploy;
  assert.match(deploy, /^      VET_AGENT_MODELS: \$\{\{ vars\.VET_AGENT_MODELS \}\}$/m, "VET_AGENT_MODELS comes from the GitHub Environment");
  const target = stepRun(deploy, "target");
  const check = (VET_AGENT_MODELS) => spawnSync(process.env.BASH ?? "bash", ["-c", target], { encoding: "utf8", env: {
    ...process.env, IMAGE_TAG: "sha-1a2b3c4", DEPLOY_HOST: "vm.example", DEPLOY_USER: "deploy", APP_URL: "https://clinic.internal", ENVIRONMENT: "staging",
    VET_CLINIC_LOCATION: "Clinic, 1 Main St", VET_AGENT_PROVIDER: "openrouter", VET_AGENT_MODEL: "minimax/minimax-m2.7", VET_MODE: "",
    GITHUB_REPOSITORY: "owner/repo", GITHUB_OUTPUT: "/dev/null", GITHUB_ENV: "/dev/null", VET_AGENT_MODELS,
  } });
  for (const bad of ["openrouter", "openrouter/", "/gpt", "a/b,", ",a/b", "a/b,,c/d", "a/b c/d", "a/b, c/d", "open router/x", "a/b;rm -rf /",
    "a/$HOME", 'a/"x"', "a/b\\c", "a/b\nc/d", "a/b\tc", "a/`id`", `a/${"x".repeat(129)}`, Array.from({ length: 40 }, (_, i) => `p${i}/${"m".repeat(60)}`).join(",")]) {
    const refused = check(bad);
    assert.notEqual(refused.status, 0, `accepted VET_AGENT_MODELS=${JSON.stringify(bad)}`);
    assert.match(refused.stdout, /::error::Invalid VET_AGENT_MODELS/);
  }
  for (const good of ["", "openrouter/minimax/minimax-m2.7,openai/gpt-5.1", "openai/gpt-5.1", "openrouter/vendor/model:free,openai/o4@2026+x"]) {
    assert.doesNotMatch(check(good).stdout, /VET_AGENT_MODELS/, `${JSON.stringify(good)} is valid`);
  }

  const script = stepRun(deploy, "settings");
  const dir = await mkdtemp(path.join(os.tmpdir(), "devops-deploy-models-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  const vmHome = path.join(dir, "vm");
  await mkdir(bin, { recursive: true });
  await writeVmFakes(bin);
  const envPath = path.join(vmHome, "vet-agent", ".env");
  await mkdir(path.dirname(envPath), { recursive: true });
  await writeFile(envPath, "OPENROUTER_API_KEY=sk-test\nOPENAI_API_KEY=sk-test-2\nexport VET_AGENT_MODELS = old/a\nVET_AGENT_MODELS: old/b\n  VET_AGENT_MODELS=old/c\nOTHER=1\n", { mode: 0o600 });
  const write = (VET_AGENT_MODELS) => spawnSync(process.env.BASH ?? "bash", ["-c", script], { cwd: root, encoding: "utf8", env: {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, VM_HOME: vmHome, ...VM_IMAGE, VET_CLINIC_LOCATION: "Clinic, 1 Main St",
    VET_AGENT_PROVIDER: "openrouter", VET_AGENT_MODEL: "minimax/minimax-m2.7", VET_MODE: "", VET_AGENT_MODELS,
  } });
  const set = write("openrouter/minimax/minimax-m2.7,openai/gpt-5.1");
  assert.equal(set.status, 0, set.stderr);
  let written = await readFile(envPath, "utf8");
  assert.deepEqual(written.split("\n").filter((line) => /VET_AGENT_MODELS/.test(line)), ["VET_AGENT_MODELS=openrouter/minimax/minimax-m2.7,openai/gpt-5.1"],
    "every old Compose form is replaced by exactly one line");
  for (const kept of ["OPENROUTER_API_KEY=sk-test", "OPENAI_API_KEY=sk-test-2", "OTHER=1", "VET_AGENT_PROVIDER=openrouter", "VET_AGENT_MODEL=minimax/minimax-m2.7"]) {
    assert.ok(written.split("\n").includes(kept), `${kept.split("=")[0]} kept`);
  }
  const again = write("openai/gpt-5.1");
  assert.equal(again.status, 0, again.stderr);
  written = await readFile(envPath, "utf8");
  assert.equal(written.match(/^VET_AGENT_MODELS=/gm).length, 1, "re-deploys replace, never duplicate");
  assert.match(written, /^VET_AGENT_MODELS=openai\/gpt-5\.1$/m);
  const unset = write("");
  assert.equal(unset.status, 0, unset.stderr);
  written = await readFile(envPath, "utf8");
  assert.doesNotMatch(written, /VET_AGENT_MODELS/, "unset writes no line, so the legacy pair is the one-item list");
  assert.match(written, /^VET_AGENT_PROVIDER=openrouter$/m);
  assert.match(written, /^VET_AGENT_MODEL=minimax\/minimax-m2\.7$/m);
  assert.deepEqual((await readdir(path.dirname(envPath))).sort(), [".env", "docker-compose.deploy.yml"], "no temporary file is left behind");
});

// #190: vars.VET_MODE is optional. It is validated, development is refused for the production environment, and it is
// written into the VM's .env only when set (unset leaves the image default, production).
test("#190 deploy passes, validates and writes vars.VET_MODE, and an unset value writes nothing", { skip: !hasDocker && NO_DOCKER }, async (t) => {
  const deploy = workflows.deploy;
  assert.match(deploy, /^      VET_MODE: \$\{\{ vars\.VET_MODE \}\}$/m, "VET_MODE comes from the GitHub Environment");
  const target = stepRun(deploy, "target");
  const check = (overrides) => spawnSync(process.env.BASH ?? "bash", ["-c", target], { encoding: "utf8", env: {
    ...process.env, IMAGE_TAG: "sha-1a2b3c4", DEPLOY_HOST: "vm.example", DEPLOY_USER: "deploy", APP_URL: "https://clinic.internal",
    VET_CLINIC_LOCATION: "Clinic, 1 Main St", VET_AGENT_PROVIDER: "openrouter", VET_AGENT_MODEL: "minimax/minimax-m2.7",
    GITHUB_REPOSITORY: "owner/repo", GITHUB_OUTPUT: "/dev/null", GITHUB_ENV: "/dev/null", ...overrides,
  } });
  for (const VET_MODE of ["staging", "Production", "dev", "production;rm -rf /"]) {
    const invalid = check({ ENVIRONMENT: "staging", VET_MODE });
    assert.notEqual(invalid.status, 0, `accepted VET_MODE=${VET_MODE}`);
    assert.match(invalid.stdout, /::error::VET_MODE must be development or production/);
  }
  const guarded = check({ ENVIRONMENT: "production", VET_MODE: "development" });
  assert.notEqual(guarded.status, 0, "development is refused for the production environment");
  assert.match(guarded.stdout, /::error::VET_MODE=development is allowed only for the staging or dev environment/);
  for (const [ENVIRONMENT, VET_MODE] of [["staging", "development"], ["staging", "production"], ["production", "production"], ["production", ""]]) {
    const ok = check({ ENVIRONMENT, VET_MODE });
    assert.doesNotMatch(ok.stdout, /VET_MODE/, `${ENVIRONMENT}/${VET_MODE || "unset"}: ${ok.stdout}`);
  }

  const script = stepRun(deploy, "settings");
  const dir = await mkdtemp(path.join(os.tmpdir(), "devops-deploy-mode-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  const vmHome = path.join(dir, "vm");
  await mkdir(bin, { recursive: true });
  await writeVmFakes(bin);
  const envPath = path.join(vmHome, "vet-agent", ".env");
  await mkdir(path.dirname(envPath), { recursive: true });
  await writeFile(envPath, "OPENROUTER_API_KEY=sk-test\nVET_MODE=production\n", { mode: 0o600 });
  const write = (VET_MODE) => spawnSync(process.env.BASH ?? "bash", ["-c", script], { cwd: root, encoding: "utf8", env: {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, VM_HOME: vmHome, ...VM_IMAGE, VET_CLINIC_LOCATION: "Clinic, 1 Main St",
    VET_AGENT_PROVIDER: "openrouter", VET_AGENT_MODEL: "minimax/minimax-m2.7", VET_MODE,
  } });
  const set = write("development");
  assert.equal(set.status, 0, set.stderr);
  let written = await readFile(envPath, "utf8");
  assert.equal(written.match(/^VET_MODE=/gm).length, 1, "replaced, never duplicated");
  assert.match(written, /^VET_MODE=development$/m);
  const unset = write("");
  assert.equal(unset.status, 0, unset.stderr);
  written = await readFile(envPath, "utf8");
  assert.doesNotMatch(written, /VET_MODE/, "an unset VET_MODE writes nothing, so the image default (production) applies");
  assert.match(written, /^OPENROUTER_API_KEY=sk-test$/m);
});

// N3 (Codex pass 3): GitHub environment names are case-insensitive. Development is allowed only for an explicit
// allowlist of non-production environments (staging, dev), compared after trimming and lowercasing; VET_MODE itself
// must be exactly development or production (odd case or whitespace is refused, never normalised).
test("#190 N3 deploy guard: development only for the staging/dev allowlist, case- and whitespace-insensitive; exact VET_MODE", () => {
  const target = stepRun(workflows.deploy, "target");
  const check = (ENVIRONMENT, VET_MODE) => spawnSync(process.env.BASH ?? "bash", ["-c", target], { encoding: "utf8", env: {
    ...process.env, IMAGE_TAG: "sha-1a2b3c4", DEPLOY_HOST: "vm.example", DEPLOY_USER: "deploy", APP_URL: "https://clinic.internal",
    VET_CLINIC_LOCATION: "Clinic, 1 Main St", VET_AGENT_PROVIDER: "openrouter", VET_AGENT_MODEL: "minimax/minimax-m2.7",
    GITHUB_REPOSITORY: "owner/repo", GITHUB_OUTPUT: "/dev/null", GITHUB_ENV: "/dev/null", ENVIRONMENT, VET_MODE,
  } });
  const environments = ["production", "Production", "PRODUCTION", " production", "production ", "Production\t", "prod",
    "staging", "Staging", " STAGING ", "dev", "Dev", "qa", ""];
  const allowlisted = (name) => ["staging", "dev"].includes(name.trim().toLowerCase());
  const modes = ["", "development", "production", "Development", "PRODUCTION", " development", "development ", "development\t", "production\n"];
  const failures = [];
  for (const environment of environments) {
    for (const mode of modes) {
      const result = check(environment, mode);
      const label = `${JSON.stringify(environment)} x ${JSON.stringify(mode)}`;
      const refusedMode = /::error::VET_MODE must be development or production/.test(result.stdout);
      const refusedEnv = /::error::VET_MODE=development is allowed only for the staging or dev environment/.test(result.stdout);
      let expected = "accepted";
      if (mode !== "" && !["development", "production"].includes(mode)) expected = "invalid";
      else if (mode === "development" && !allowlisted(environment)) expected = "guarded";
      const actual = refusedMode ? "invalid" : refusedEnv ? "guarded" : /VET_MODE/.test(result.stdout) ? "other" : "accepted";
      if (actual !== expected || (expected !== "accepted" && result.status === 0)) failures.push(`${label}: expected ${expected}, got ${actual} (${result.status})`);
    }
  }
  assert.deepEqual(failures, []);
});

// N4 (Codex pass 3): every assignment form Compose reads from .env (export, indentation, spaces around = or a YAML
// colon, quotes, trailing comments) is replaced, so clearing vars.VET_MODE really means production on the VM.
const COMPOSE_FORMS = ["VET_MODE=development", "export VET_MODE=development", "  VET_MODE=development", "\tVET_MODE=development",
  "VET_MODE = development", 'VET_MODE="development"', "VET_MODE='development'", "VET_MODE=development # old", "VET_MODE: development",
  'export  VET_MODE = "development"'];
// Lines Compose would read as an assignment to VET_MODE (comments are not assignments).
const composeAssignments = (text) => text.split("\n").filter((line) => /^\s*(export\s+)?VET_MODE\s*[=:]/.test(line));
test("#190 N4 deploy replaces every Compose form of an old VET_MODE line; unset leaves none", { skip: !hasDocker && NO_DOCKER }, async (t) => {
  const script = stepRun(workflows.deploy, "settings");
  const dir = await mkdtemp(path.join(os.tmpdir(), "devops-deploy-forms-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  const vmHome = path.join(dir, "vm");
  await mkdir(bin, { recursive: true });
  await writeVmFakes(bin);
  const envPath = path.join(vmHome, "vet-agent", ".env");
  await mkdir(path.dirname(envPath), { recursive: true });
  const write = (VET_MODE) => spawnSync(process.env.BASH ?? "bash", ["-c", script], { cwd: root, encoding: "utf8", env: {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, VM_HOME: vmHome, ...VM_IMAGE, VET_CLINIC_LOCATION: "Clinic, 1 Main St",
    VET_AGENT_PROVIDER: "openrouter", VET_AGENT_MODEL: "minimax/minimax-m2.7", VET_MODE,
  } });
  for (const form of COMPOSE_FORMS) {
    for (const [mode, expected] of [["", []], ["production", ["VET_MODE=production"]], ["development", ["VET_MODE=development"]]]) {
      await writeFile(envPath, `OPENROUTER_API_KEY=sk-test\n${form}\n# VET_MODE=development (a comment stays)\nOTHER=1\n`, { mode: 0o600 });
      const result = write(mode);
      assert.equal(result.status, 0, `${JSON.stringify(form)} -> ${mode || "unset"}: ${result.stderr}`);
      const written = await readFile(envPath, "utf8");
      assert.deepEqual(composeAssignments(written), expected, `${JSON.stringify(form)} -> ${mode || "unset"}`);
      assert.match(written, /^OPENROUTER_API_KEY=sk-test$/m);
      assert.match(written, /^OTHER=1$/m);
      assert.match(written, /^# VET_MODE=development \(a comment stays\)$/m);
    }
  }
});

// N6 (Codex pass 4): a UTF-8 byte-order mark or CRLF line endings must not hide an old assignment, and the deploy
// trusts real Compose, not its own parser: after installing .env it reads the app service's effective VET_MODE with
// `docker compose config` and restores the previous .env when that is not the intended mode (production when unset).
test("#190 N6 deploy strips a BOM and CRLF, then verifies the effective VET_MODE with real docker compose config", { skip: !hasDocker && NO_DOCKER }, async (t) => {
  const script = stepRun(workflows.deploy, "settings");
  const dir = await mkdtemp(path.join(os.tmpdir(), "devops-deploy-n6-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  const vmHome = path.join(dir, "vm");
  await mkdir(bin, { recursive: true });
  await writeVmFakes(bin);
  const envPath = path.join(vmHome, "vet-agent", ".env");
  await mkdir(path.dirname(envPath), { recursive: true });
  const write = (VET_MODE, extra = {}) => spawnSync(process.env.BASH ?? "bash", ["-c", script], { cwd: root, encoding: "utf8", env: {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, VM_HOME: vmHome, ...VM_IMAGE, VET_CLINIC_LOCATION: "Clinic, 1 Main St",
    VET_AGENT_PROVIDER: "openrouter", VET_AGENT_MODEL: "minimax/minimax-m2.7", VET_MODE, ...extra,
  } });
  // What real Compose resolves for the app service on the fake VM (never printed beyond the mode).
  const resolved = () => {
    const config = spawnSync("docker", ["compose", "-f", "docker-compose.deploy.yml", "config", "--format", "json", "app"], {
      cwd: path.dirname(envPath), encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, ...VM_IMAGE } });
    assert.equal(config.status, 0, "compose config");
    return JSON.parse(config.stdout).services.app.environment.VET_MODE;
  };
  const BOM = "﻿";
  const forms = [
    ["BOM", `${BOM}VET_MODE=development\nOTHER=1\n`], ["BOM export", `${BOM}export VET_MODE=development\nOTHER=1\n`],
    ["BOM spaced", `${BOM}  VET_MODE = development\nOTHER=1\n`], ["CRLF", "OTHER=1\r\nVET_MODE=development\r\n"],
    ["CRLF export", "OTHER=1\r\nexport VET_MODE=development\r\n"], ["CRLF spaced", "OTHER=1\r\n VET_MODE = development \r\n"],
    ["BOM CRLF", `${BOM}VET_MODE=development\r\nOTHER=1\r\n`],
  ];
  const failures = [];
  for (const [label, content] of forms) {
    for (const [mode, expected] of [["", "production"], ["production", "production"], ["development", "development"]]) {
      await writeFile(envPath, content, { mode: 0o600 });
      const result = write(mode);
      const written = await readFile(envPath, "utf8");
      const actual = result.status === 0 ? resolved() : `exit ${result.status}`;
      if (actual !== expected) failures.push(`${label} with ${mode || "unset"}: ${actual}`);
      if (written.includes(BOM) || written.includes("\r")) failures.push(`${label} with ${mode || "unset"}: BOM or CR kept`);
      if (!/^OTHER=1$/m.test(written)) failures.push(`${label} with ${mode || "unset"}: other settings lost`);
    }
  }
  assert.deepEqual(failures, []);

  // The read-back is the source of truth: a VET_MODE the VM's login environment exports outranks .env in Compose, so
  // no .env filter can fix it. The deploy must fail, name only the variable and the two modes, and restore .env.
  const before = "OPENROUTER_API_KEY=sk-secret-value\nOTHER=1\n";
  for (const [mode, login, expected, got] of [["", "development", "production", "development"], ["development", "production", "development", "production"]]) {
    await writeFile(envPath, before, { mode: 0o600 });
    const refused = write(mode, { VM_LOGIN_VET_MODE: login });
    assert.notEqual(refused.status, 0, `the read-back refuses ${login} when ${expected} is intended`);
    assert.match(refused.stderr, new RegExp(`VET_MODE: expected ${expected}, got ${got}`));
    assert.doesNotMatch(`${refused.stdout}${refused.stderr}`, /sk-secret-value|OTHER=1|"services"|vet-agent_default/, "no .env or config output");
    assert.equal(await readFile(envPath, "utf8"), before, "the previous .env is restored");
    assert.deepEqual((await readdir(path.dirname(envPath))).sort(), [".env", "docker-compose.deploy.yml"], "no backup left behind");
  }
});

// N7 (Codex pass 5): the candidate .env is verified before it is installed, so a hang-up, termination, failed check or
// failed mv leaves either the old .env byte for byte or the verified new one, never an unchecked file or a leftover.
test("#190 N7 deploy verifies the candidate before installing it; interruptions and failures keep the old .env", { skip: !hasDocker && NO_DOCKER }, async (t) => {
  const script = stepRun(workflows.deploy, "settings");
  const dir = await mkdtemp(path.join(os.tmpdir(), "devops-deploy-n7-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  const vmHome = path.join(dir, "vm");
  await mkdir(bin, { recursive: true });
  await writeVmFakes(bin);
  const envPath = path.join(vmHome, "vet-agent", ".env");
  await mkdir(path.dirname(envPath), { recursive: true });
  const write = (VET_MODE, extra = {}) => spawnSync(process.env.BASH ?? "bash", ["-c", script], { cwd: root, encoding: "utf8", env: {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, VM_HOME: vmHome, ...VM_IMAGE, VET_CLINIC_LOCATION: "Clinic, 1 Main St",
    VET_AGENT_PROVIDER: "openrouter", VET_AGENT_MODEL: "minimax/minimax-m2.7", VET_MODE, ...extra,
  } });
  const old = "OPENROUTER_API_KEY=sk-secret-value\nVET_MODE=production\nOTHER=1\n";
  const verifiedNew = 'OPENROUTER_API_KEY=sk-secret-value\nOTHER=1\nVET_CLINIC_LOCATION="Clinic, 1 Main St"\n' +
    "VET_AGENT_PROVIDER=openrouter\nVET_AGENT_MODEL=minimax/minimax-m2.7\nVET_MODE=development\n";
  const leftovers = async () => (await readdir(path.dirname(envPath))).filter((name) => name !== ".env" && name !== "docker-compose.deploy.yml");
  const cases = [
    ["HUP during verification", { VM_FAKE_SIGNAL: "HUP" }],
    ["TERM during verification", { VM_FAKE_SIGNAL: "TERM" }],
    ["INT during verification", { VM_FAKE_SIGNAL: "INT" }],
    ["verification command fails", { VM_FAKE_DOCKER_FAIL: "1" }],
    ["verification disagrees (VM login VET_MODE)", { VM_LOGIN_VET_MODE: "production" }],
    ["install mv fails", { VM_FAKE_MV_FAIL: "1" }],
  ];
  for (const [label, extra] of cases) {
    await writeFile(envPath, old, { mode: 0o600 });
    const result = write("development", extra);
    assert.notEqual(result.status, 0, `${label}: the deploy step fails`);
    assert.equal(await readFile(envPath, "utf8"), old, `${label}: the old .env is untouched`);
    assert.equal((await stat(envPath)).mode & 0o777, 0o600, `${label}: .env stays private`);
    assert.deepEqual(await leftovers(), [], `${label}: no candidate or backup is left`);
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /sk-secret-value|OTHER=1|"services"/, `${label}: nothing from .env or the config is printed`);
  }
  // Success: the verified new file is installed, private, and nothing else remains.
  await writeFile(envPath, old, { mode: 0o600 });
  const ok = write("development");
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(await readFile(envPath, "utf8"), verifiedNew);
  assert.equal((await stat(envPath)).mode & 0o777, 0o600);
  assert.deepEqual(await leftovers(), []);
  // The step verifies a candidate file before one atomic install and keeps no backup or restore path.
  assert.match(script, /--env-file "\$candidate"/);
  assert.match(script, /mv "\$candidate" \.env/);
  assert.doesNotMatch(script, /backup|previous/);
});

// N8 (Codex pass 6): Compose variables in the VM login (COMPOSE_ENV_FILES, COMPOSE_DISABLE_ENV_FILE) must not change
// what the final `up` interpolates, so the check and the deploy resolve the same mode. N9: a failure while normalising
// the old .env, or a candidate that lost any non-managed key, aborts before anything is installed.
test("#190 N8/N9 deploy: the final up resolves the verified mode; normalisation failures and key loss abort", { skip: !hasDocker && NO_DOCKER }, async (t) => {
  const settings = stepRun(workflows.deploy, "settings");
  const switchStep = namedStepRun(workflows.deploy, "Switch to the new image");
  const dir = await mkdtemp(path.join(os.tmpdir(), "devops-deploy-n8-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  const vmHome = path.join(dir, "vm");
  await mkdir(bin, { recursive: true });
  await writeVmFakes(bin);
  const vm = path.join(vmHome, "vet-agent");
  const envPath = path.join(vm, ".env");
  await mkdir(vm, { recursive: true });
  const record = path.join(dir, "up-mode");
  const run = (script, VET_MODE, extra = {}) => spawnSync(process.env.BASH ?? "bash", ["-c", script], { cwd: root, encoding: "utf8", env: {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, VM_HOME: vmHome, ...VM_IMAGE, VET_CLINIC_LOCATION: "Clinic, 1 Main St",
    VET_AGENT_PROVIDER: "openrouter", VET_AGENT_MODEL: "minimax/minimax-m2.7", VET_MODE, ...extra,
  } });
  const leftovers = async () => (await readdir(vm)).filter((name) => ![".env", "docker-compose.deploy.yml", "dev.env"].includes(name));
  await writeFile(path.join(vm, "dev.env"), "VET_MODE=development\n", { mode: 0o600 });

  // N8: the login points Compose at a development file, or disables .env; the deploy still runs the verified mode.
  for (const [label, mode, login] of [
    ["COMPOSE_ENV_FILES=dev.env, production intended", "", { VM_LOGIN_COMPOSE_ENV_FILES: "dev.env" }],
    ["COMPOSE_ENV_FILES=dev.env, production explicit", "production", { VM_LOGIN_COMPOSE_ENV_FILES: "dev.env" }],
    ["COMPOSE_DISABLE_ENV_FILE=1, development intended", "development", { VM_LOGIN_COMPOSE_DISABLE_ENV_FILE: "1" }],
  ]) {
    await writeFile(envPath, "OPENROUTER_API_KEY=sk-secret-value\nOTHER=1\n", { mode: 0o600 });
    const checked = run(settings, mode, login);
    assert.equal(checked.status, 0, `${label}: settings ${checked.stderr}`);
    await rm(record, { force: true });
    const deployed = run(switchStep, mode, { ...login, VM_FAKE_UP_RECORD: record });
    assert.equal(deployed.status, 0, `${label}: switch ${deployed.stderr}`);
    assert.equal((await readFile(record, "utf8")).trim(), mode || "production", `${label}: the final up resolves the verified mode`);
  }
  // A VM login VET_MODE still fails the check (unchanged).
  await writeFile(envPath, "OPENROUTER_API_KEY=sk-secret-value\nOTHER=1\n", { mode: 0o600 });
  assert.notEqual(run(settings, "", { VM_LOGIN_VET_MODE: "development" }).status, 0);

  // N9: an injected normalisation failure (exit 74) and a filter that drops every preserved key both abort before install.
  const old = "OPENROUTER_API_KEY=sk-secret-value\nexport OTHER=1\n  SPACED = yes\nVET_MODE=production\n";
  for (const [label, extra, message] of [
    ["normalisation fails (exit 74)", { VM_FAKE_SED_FAIL: "1" }, /could not read vet-agent\/\.env/],
    ["filter drops the preserved keys", { VM_FAKE_GREP_EMPTY: "1" }, /settings other than the managed keys would be lost/],
  ]) {
    await writeFile(envPath, old, { mode: 0o600 });
    const result = run(settings, "development", extra);
    assert.notEqual(result.status, 0, `${label}: aborts`);
    assert.match(result.stderr, message, label);
    assert.equal(await readFile(envPath, "utf8"), old, `${label}: .env is byte for byte unchanged`);
    assert.deepEqual(await leftovers(), [], `${label}: no candidate left`);
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /sk-secret-value|OPENROUTER_API_KEY|OTHER|SPACED/, `${label}: no keys or values printed`);
  }
  // The happy path keeps every non-managed key, whatever its form.
  await writeFile(envPath, old, { mode: 0o600 });
  const ok = run(settings, "development");
  assert.equal(ok.status, 0, ok.stderr);
  const written = await readFile(envPath, "utf8");
  for (const line of ["OPENROUTER_API_KEY=sk-secret-value", "export OTHER=1", "  SPACED = yes", "VET_MODE=development"]) {
    assert.ok(written.split("\n").includes(line), `kept ${line.split("=")[0].trim()}`);
  }
});

test("Deploy runs the prescription smoke test after the health check: full on staging, read-only elsewhere, rollback on failure", async (t) => {
  const deploy = workflows.deploy;
  assert.ok(deploy.indexOf("- id: rx_smoke") > deploy.indexOf("id: smoke"), "runs after the health smoke test");
  assert.match(deploy, /steps\.rx_smoke\.outcome == 'failure'/, "a failed prescription smoke test rolls back");
  const script = stepRun(deploy, "rx_smoke");
  const dir = await mkdtemp(path.join(os.tmpdir(), "devops-rx-smoke-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  const vmHome = path.join(dir, "vm");
  await mkdir(path.join(vmHome, "vet-agent"), { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, "ssh"), `#!/usr/bin/env bash\nshift\ncd "$VM_HOME" && exec "$@"\n`, { mode: 0o755 });
  // A fake docker that records its arguments and the image variables compose would see.
  await writeFile(path.join(bin, "docker"), `#!/usr/bin/env bash\nprintf '%s|%s|%s\\n' "$IMAGE_REPO" "$IMAGE_TAG" "$*" > "$VM_HOME/docker-call"\nexit "\${DOCKER_EXIT:-0}"\n`, { mode: 0o755 });
  const run = (ENVIRONMENT, extra = {}) => spawnSync(process.env.BASH ?? "bash", ["-c", script], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, VM_HOME: vmHome, ENVIRONMENT, IMAGE_REPO: "owner/repo", IMAGE_TAG: "sha-1a2b3c4", ...extra },
  });
  const call = () => readFile(path.join(vmHome, "docker-call"), "utf8");

  const staging = run("staging");
  assert.equal(staging.status, 0, staging.stderr);
  assert.equal(await call(), "owner/repo|sha-1a2b3c4|compose --env-file .env -f docker-compose.deploy.yml exec -T app node scripts/smoke-prescription.js\n");
  for (const environment of ["production", "dev"]) {
    const other = run(environment);
    assert.equal(other.status, 0, other.stderr);
    assert.match(await call(), /smoke-prescription\.js --config-only\n$/, `${environment} never writes a synthetic prescription`);
  }
  assert.notEqual(run("staging", { DOCKER_EXIT: "1" }).status, 0, "a failing smoke test fails the step");
});

test('70: CI audit job runs Node 24 production gate', () => {
  const audit = section(workflows.ci, 'audit', 2);
  assert.match(audit, /node-version: 24/);
  assert.match(audit, /run: npm ci/);
  assert.match(audit, /run: node scripts\/audit-gate.js/);
  assert.match(audit, /timeout-minutes:/);
});
test('70: weekly audit reports failures with least privilege and serialized issue updates', async () => {
  const source = await readFile(path.join(workflowDir, 'security-audit.yml'), 'utf8');
  assert.match(source, /schedule:\n\s+- cron:/);
  assert.match(source, /workflow_dispatch:/);
  assert.match(source, /issues: write/);
  assert.match(source, /contents: read/);
  assert.match(source, /cancel-in-progress: false/);
  assert.match(source, /ref: main/);
  assert.match(source, /if: failure\(\) && steps\.audit\.outcome == 'failure'/);
  assert.match(source, /reportAuditFailure/);
});
test('70: Dependabot weekly npm and Actions security update groups', async () => {
  const source = await readFile(path.join(root, '.github/dependabot.yml'), 'utf8');
  for (const ecosystem of ['npm', 'github-actions']) assert.ok(source.includes(`package-ecosystem: "${ecosystem}"`));
  assert.equal([...source.matchAll(/interval: "weekly"/g)].length, 2);
  assert.equal([...source.matchAll(/applies-to: security-updates/g)].length, 2);
});
