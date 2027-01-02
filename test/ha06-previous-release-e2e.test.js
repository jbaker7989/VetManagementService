import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { installedTreeDifference } from "../scripts/lock-tree-match.js";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const gate = path.join(root, "scripts/compat-previous-release.sh");
// Without an explicit ref, walk HEAD's first-parent history to the newest commit whose PostgreSQL adapter lacks the
// bridge's code marker: the release before the bridge. A checkout without that history skips (round 20 validation V4).
function preBridgeRef() {
  const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const commits = git("rev-list", "--first-parent", "--max-count=500", "HEAD");
  if (commits.status !== 0) return undefined;
  return commits.stdout.split("\n").filter(Boolean).find((commit) =>
    git("grep", "-q", "MIGRATION_COMPATIBILITY_PROTOCOL", commit, "--", "lib/storage/postgresAuthority.js").status === 1 &&
    git("cat-file", "-e", `${commit}:lib/storage/postgresAuthority.js`).status === 0);
}
const legacyRef = process.env.VET_HA06_LEGACY_REF || preBridgeRef();

test("HA-06 AC1/AC2: the previous-release gate rehearses both ref types and rejects a destructive expansion", {
  skip: !process.env.VET_PG_TEST_URL || !legacyRef, timeout: 170_000,
}, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-ha06-previous-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const run = (command, args, cwd = directory, extra = {}) => exec(command, args, {
    cwd, timeout: 125_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, ...extra },
  });
  const repo = (...args) => run("git", args);
  await repo("init", "--quiet");
  await repo("fetch", "--quiet", "--depth=1", root, legacyRef);
  await repo("checkout", "--quiet", "--detach", "FETCH_HEAD");
  await symlink(path.join(root, "node_modules"), path.join(directory, "node_modules"));
  const candidateLock = JSON.parse(await readFile(path.join(root, "package-lock.json"), "utf8"));
  const legacyLock = JSON.parse(await readFile(path.join(directory, "package-lock.json"), "utf8"));
  // Reusing candidate node_modules is a speed optimization only. A Dependabot update can change the
  // installed tree, in which case the compatibility gate must install the legacy release's own lock.
  const legacyGateEnv = { VET_COMPAT_REUSE_NODE_MODULES: installedTreeDifference(legacyLock, candidateLock) === null ? "1" : "0" };
  const candidateGateEnv = { VET_COMPAT_REUSE_NODE_MODULES: "1" };
  const shipped = path.join(root, "lib/storage/migrations/pg");
  // The legacy exception applies only to the bridge itself. Later expansions are tested against the bridged release below.
  const migrations = (await readdir(shipped)).sort();
  const bridgeIndex = migrations.findIndex((name) => /^\d{3}-migration-compatibility\.sql$/.test(name));
  assert.ok(bridgeIndex >= 0, "the candidate ships the migration compatibility bridge");
  const bootstrapDir = path.join(directory, "bootstrap-migrations");
  await mkdir(bootstrapDir);
  for (const name of migrations.slice(0, bridgeIndex + 1)) await cp(path.join(shipped, name), path.join(bootstrapDir, name));
  const legacy = await run("bash", [gate, "HEAD"], directory, { ...legacyGateEnv, VET_COMPAT_MIGRATIONS_DIR: bootstrapDir });
  assert.match(legacy.stdout, /legacy bootstrap readiness exception exercised/);
  assert.match(legacy.stdout, /previous PostgreSQL HTTP readiness passed/);
  // The release's runtime tree. eval/specialists holds the reviewed specialist policies the server loads at startup.
  const releaseFiles = ["lib", "test", "scripts", "eval/specialists", "server.js", "package.json", "package-lock.json", ".npmrc"];
  for (const item of releaseFiles) await cp(path.join(root, item), path.join(directory, item), { recursive: true });
  await repo("add", ...releaseFiles);
  await repo("-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid", "commit", "--quiet", "-m", "Synthetic bridge release");
  const migrationsDir = path.join(directory, "candidate-migrations");
  await cp(shipped, migrationsDir, { recursive: true });
  const expansion = path.join(migrationsDir, "990-expand.sql");
  await writeFile(expansion, "-- min-app-version: 1.0.0\nCREATE TABLE synthetic_expand (id text);\n");
  const bridgeEnv = { ...candidateGateEnv, VET_COMPAT_MIGRATIONS_DIR: migrationsDir };
  const bridge = await run("bash", [gate, "HEAD"], directory, bridgeEnv);
  assert.match(bridge.stdout, /previous PostgreSQL HTTP readiness passed/);
  assert.doesNotMatch(bridge.stdout, /legacy bootstrap readiness exception exercised/);
  const packageFile = path.join(directory, "package.json");
  const packageInfo = JSON.parse(await readFile(packageFile, "utf8"));
  packageInfo.version = "1.0.0-rc.1";
  await writeFile(packageFile, JSON.stringify(packageInfo));
  const previousMigrations = path.join(directory, "lib/storage/migrations/pg");
  for (const name of migrations.slice(bridgeIndex)) await rm(path.join(previousMigrations, name));
  await repo("add", "lib", "package.json");
  await repo("-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid", "commit", "--quiet", "-m", "Synthetic older bridge release");
  await assert.rejects(run("bash", [gate, "HEAD"], directory, bridgeEnv),
    (error) => /SCHEMA_APP_VERSION_UNSUPPORTED/.test(error.stderr) && !/legacy bootstrap readiness exception exercised/.test(error.stdout));
  await writeFile(expansion, "-- min-app-version: 1.0.0\nTRUNCATE TABLE records;\n");
  await assert.rejects(run("bash", [gate, "HEAD"], directory, bridgeEnv), /990-expand.sql.*TRUNCATE/);
});
