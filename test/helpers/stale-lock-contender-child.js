// #266 AC6: a REAL separate archiver process contending for the per-clinic directory checkpoint lock through
// lib/archive/checkpoint.js openCheckpoint, for the held-winner race (test/helpers/staleLockRace.js).
// Usage: node stale-lock-contender-child.js <checkpointDir> <syncDir>
// It writes <syncDir>/ready-<pid>, waits for <syncDir>/go, and tries the lock. A winner writes <syncDir>/got-<pid> and
// HOLDS the lock until <syncDir>/release exists (the parent writes it only after every loser has returned), then
// releases. It prints one JSON line: {"r":"GOT","got":<ms>,"rel":<ms>} or {"r":"NO <code>","at":<ms>}, with
// wall-clock milliseconds (performance.timeOrigin + performance.now()). Nothing is mocked.
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openCheckpoint } from "../../lib/archive/checkpoint.js";

const [dir, syncDir] = process.argv.slice(2);
const now = () => performance.timeOrigin + performance.now();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
writeFileSync(path.join(syncDir, `ready-${process.pid}`), "1");
while (!existsSync(path.join(syncDir, "go"))) await sleep(1);
let checkpoint;
try {
  checkpoint = await openCheckpoint(dir, { clinicId: "north" });
} catch (error) {
  process.stdout.write(`${JSON.stringify({ r: `NO ${error.code ?? "error"}`, at: now() })}\n`);
  process.exit(0);
}
const got = now();
writeFileSync(path.join(syncDir, `got-${process.pid}`), "1");
while (!existsSync(path.join(syncDir, "release"))) await sleep(1);
const rel = now();
await checkpoint.release();
process.stdout.write(`${JSON.stringify({ r: "GOT", got, rel })}\n`);
