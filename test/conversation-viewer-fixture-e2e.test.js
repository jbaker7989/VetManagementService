// #264 end-to-end: the normal browser entry point (node --test on the conversation-viewer browser file)
// with the test-only sign-in stall exits in bounded time, names the stalled phase and leaves nothing behind.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const WATCHDOG_MS = 45000; // above the ordinary setup deadlines, so only a real hang reaches it

test("the broken-chain browser test fails fast with the sign-in phase named when its setup stalls", { timeout: 90000 }, async (t) => {
  const work = await mkdtemp(path.join(os.tmpdir(), "vet-264-e2e-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const childTmp = path.join(work, "tmp");
  await mkdir(childTmp);
  const marker = path.join(work, "chrome-launched");
  const chrome = path.join(work, "chrome.sh");
  await writeFile(chrome, `#!/bin/sh\ntouch "${marker}"\nexit 1\n`);
  await chmod(chrome, 0o755);

  // Run as a top-level `node --test` invocation, not as a subtest of this runner.
  const { NODE_TEST_CONTEXT, ...parentEnv } = process.env;
  const child = spawn(process.execPath, ["--test", "--test-name-pattern", "broken chain", "test/browser/conversation-viewer.browser.test.js"], {
    cwd: root,
    env: { ...parentEnv, TMPDIR: childTmp, QA_CHROME: chrome, VET_TEST_CONVERSATION_FIXTURE_STALL: "sign-in", VET_TEST_CONVERSATION_FIXTURE_STALL_MS: "500" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const started = performance.now();
  let killed = false;
  const watchdog = setTimeout(() => { killed = true; child.kill("SIGKILL"); }, WATCHDOG_MS);
  const [code] = await new Promise((resolve) => child.once("close", (...args) => resolve(args)));
  clearTimeout(watchdog);
  const elapsed = Math.round(performance.now() - started);

  assert.equal(killed, false, `the browser test did not exit within ${WATCHDOG_MS} ms; output:\n${output.slice(-2000)}`);
  assert.notEqual(code, 0, "the stalled fixture fails the test");
  assert.match(output, /conversation-viewer fixture phase "sign-in" did not settle within 500 ms of reaching its stalled step/);
  assert.match(output, /step: GET \/authorize/);
  assert.match(output, /completed: store \d+ ms, oidc-provider \d+ ms, app-server \d+ ms/);
  assert.doesNotMatch(output, /FIXTURE_CLEANUP_INCOMPLETE/, "every resource was released");
  assert.doesNotMatch(output, /state=|code_challenge|__Host-vet-staff=/, "diagnostics are sanitized");
  assert.equal(existsSync(marker), false, "Chrome was never launched");
  assert.deepEqual(await readdir(childTmp), [], "no store or Chrome profile directory was left behind");
  t.diagnostic(`stalled browser entry point exited with ${code} after ${elapsed} ms`);
});
