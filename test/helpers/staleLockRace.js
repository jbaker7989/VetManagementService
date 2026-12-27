// #266 AC6: the held-winner stale-lock race. Every contender (test/helpers/stale-lock-contender-child.js) signals ready
// before `go`, and a winner HOLDS the lock until every loser has returned, so a second GOT within one race can only be
// a simultaneous owner. classifyTrial also checks the ownership intervals, so a valid sequential reacquisition after a
// release (which the old C3R #18 lifetime "exactly one GOT" rule miscounted) is never reported as a breach. No sleeps
// are used as synchronisation; every wait is bounded and every child is stopped before its directories are removed.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHILD = path.join(HERE, "stale-lock-contender-child.js");
const ROOT = path.join(HERE, "..", "..");
const WAIT_MS = 30000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// "none" | "one" | "sequential" (each later holder acquired at or after the previous release) | "overlap" (a breach).
export function classifyTrial(reports) {
  const holders = reports.filter((report) => report.r === "GOT").sort((a, b) => a.got - b.got);
  if (holders.length === 0) return "none";
  if (holders.length === 1) return "one";
  for (let i = 1; i < holders.length; i += 1) if (holders[i].got < holders[i - 1].rel) return "overlap";
  return "sequential";
}

// The winner may release once every contender that does not hold the lock has returned.
export const shouldRelease = ({ procs, exited, holding }) => (holding === 0 ? exited >= procs : exited >= procs - holding);

async function tempDir(t, prefix) {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

// A checkpoint directory whose lock was left by a process on THIS host that no longer exists.
export async function staleLockDir(t, { pid = 2 ** 22 + 12345 } = {}) {
  const dir = await tempDir(t, "vet-266-race-");
  await writeFile(path.join(dir, "north.lock"), JSON.stringify({ pid, host: os.hostname(), at: "2026-12-12T00:00:00.000Z" }));
  return dir;
}

async function waitFor(check, what) {
  const deadline = Date.now() + WAIT_MS;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(1);
  }
}

// Runs one held-winner race of `procs` real processes on `dir` and resolves with their JSON reports.
export async function runHeldRace(t, dir, procs) {
  const sync = await tempDir(t, "vet-266-race-sync-");
  let exited = 0;
  const children = Array.from({ length: procs }, () => {
    const child = spawn(process.execPath, [CHILD, dir, sync], { cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const done = new Promise((resolve) => child.on("close", (code) => { exited += 1; resolve({ code, stdout, stderr }); }));
    t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); await done; });
    return done;
  });
  const count = (prefix) => readdirSync(sync).filter((name) => name.startsWith(prefix)).length;
  await waitFor(() => count("ready-") >= procs || exited > 0, "every contender to be ready");
  writeFileSync(path.join(sync, "go"), "1");
  await waitFor(() => shouldRelease({ procs, exited, holding: count("got-") }), "every loser to return");
  writeFileSync(path.join(sync, "release"), "1");
  const results = await Promise.all(children);
  return results.map(({ code, stdout, stderr }) => {
    if (code !== 0 || !stdout.trim()) throw new Error(`contender failed (exit ${code}): ${stderr}`);
    return JSON.parse(stdout.trim());
  });
}

export const lockFileOf = (dir) => path.join(dir, "north.lock");
export const lockExists = (dir) => existsSync(lockFileOf(dir));
