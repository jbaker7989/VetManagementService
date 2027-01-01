import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repo = new URL("../", import.meta.url);

test("#221 E2E AC1–AC6: normal npm CLI reports the selected policy and deployment gate without local paths", async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "photo-policy-e2e-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const run = (cwd) => spawnSync("npm", ["run", "--silent", "check:photo-policy"], {
    cwd,
    env: { ...process.env, npm_config_cache: join(scratch, "npm-cache") },
    encoding: "utf8",
    timeout: 20_000,
  });

  const result = run(fileURLToPath(repo));
  assert.equal(result.status, 0, `check:photo-policy must complete: ${result.stderr}`);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /postgres-bytea.*sqlite-blob/);
  assert.match(result.stdout, /Deployment blocked: clinic owner approval required for visit retention\/archive and clinical use/);
  assert.ok(!result.stdout.includes(fileURLToPath(repo)));

  await mkdir(join(scratch, "scripts"));
  for (const path of ["package.json", "scripts/check-photo-policy.js"]) {
    await copyFile(new URL(path, repo), join(scratch, path));
  }
  const broken = run(scratch);
  assert.equal(broken.status, 1);
  assert.equal(broken.stdout, "");
  assert.equal(broken.stderr.trim(), "PHOTO_POLICY_INVALID: REQUIRED_INPUT_UNREADABLE");
  assert.ok(!broken.stderr.includes(scratch));
});
