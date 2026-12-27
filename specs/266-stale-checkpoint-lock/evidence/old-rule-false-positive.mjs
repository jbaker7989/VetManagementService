// #266 AC6 evidence only: ONE deterministic real-process run of the OLD C3R #18 design (old-claude-review-lock-child.js, a copy of the removed test/helpers/claude-review-lock-child.js;
// winner holds then releases). A second contender is started only after the first has released, so the two holders
// cannot overlap; the old lifetime rule ("exactly one GOT per trial") still counts two GOT and fails.
import { spawn } from "node:child_process";
import os from "node:os"; import path from "node:path";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
const ROOT = new URL("../../../", import.meta.url).pathname;
const CHILD = new URL("./old-claude-review-lock-child.js", import.meta.url).pathname;
const run = (args) => new Promise((resolve) => { const c = spawn(process.execPath, [CHILD, ...args], { cwd: ROOT }); let o = ""; c.stdout.on("data", (d) => { o += d; }); c.on("close", () => resolve(o.trim())); });
const dir = await mkdtemp(path.join(os.tmpdir(), "vet-266-old-")); const sync = await mkdtemp(path.join(os.tmpdir(), "vet-266-old-sync-"));
await writeFile(path.join(dir, "north.lock"), JSON.stringify({ pid: 2 ** 22 + 26604, host: os.hostname(), at: "2026-12-12T00:00:00.000Z" }));
await writeFile(path.join(sync, "go"), "1");
const first = await run([dir, sync, "50"]);   // reclaims the stale lock, holds 50 ms, releases, exits
const second = await run([dir, sync, "50"]);  // starts after the release: a valid sequential acquisition
const outputs = [first, second];
const holders = outputs.filter((line) => line === "GOT").length;
console.log("outputs:", JSON.stringify(outputs), "| overlapping holders: 0 (second started after first exited)");
console.log(`old C3R #18 assertion holders === 1: ${holders === 1 ? "PASS" : `FAIL (holders = ${holders})`}`);
await rm(dir, { recursive: true, force: true }); await rm(sync, { recursive: true, force: true });
