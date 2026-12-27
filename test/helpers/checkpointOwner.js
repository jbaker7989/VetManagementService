// #266 parent side of test/helpers/checkpoint-owner-child.js: spawns real archiver processes that hold a directory
// checkpoint handle and run commands in the exact order a test sends them. Every wait is bounded; every child is
// stopped before its directories are removed (t.after runs in reverse registration order).
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), "checkpoint-owner-child.js");
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const WAIT_MS = 30000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitFor(check, what, waitMs = WAIT_MS) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(1);
  }
}

export async function tempDir(t, prefix) {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

// Spawns a ready owner process for `dir`. send(command) resolves with the child's answer ({ r }).
export async function spawnOwner(t, dir, name = "owner") {
  const sync = await tempDir(t, `vet-266-${name}-`);
  const child = spawn(process.execPath, [CHILD, dir, sync], { cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME }, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exited = new Promise((resolve) => child.on("close", resolve));
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); await exited; });
  await waitFor(() => existsSync(path.join(sync, "ready")) || child.exitCode !== null, `${name} ready`);
  if (child.exitCode !== null) throw new Error(`${name} exited early: ${stderr}`);
  let n = 0;
  return {
    name,
    // Writes the command without waiting, so several processes can be started back to back.
    post(command) {
      n += 1;
      const file = path.join(sync, `cmd-${n}`);
      writeFileSync(`${file}.tmp`, command);
      renameSync(`${file}.tmp`, file);
      const done = path.join(sync, `done-${n}`);
      return waitFor(() => existsSync(done) || (child.exitCode !== null && "exited"), `${name} ${command}`)
        .then((seen) => {
          if (seen === "exited" && !existsSync(done)) throw new Error(`${name} exited during ${command}: ${stderr}`);
          return JSON.parse(readFileSync(done, "utf8"));
        });
    },
    send(command) { return this.post(command); },
    async exit() { await this.post("exit"); await exited; },
  };
}
