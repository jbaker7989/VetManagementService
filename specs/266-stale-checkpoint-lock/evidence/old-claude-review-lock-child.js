// #266 evidence copy of the removed test/helpers/claude-review-lock-child.js (the old C3R #18 child), kept so
// evidence/old-rule-false-positive.mjs can rerun.
// Cycle 3 independent Claude review: a REAL separate archiver process that tries to take the per-clinic archive
// checkpoint lock (lib/archive/checkpoint.js openCheckpoint), holds it briefly and reports whether it got it.
// Usage: node claude-review-lock-child.js <checkpointDir> <syncDir> <holdMs>
// It waits for <syncDir>/go so several processes contend at the same moment. Nothing is mocked.
import { existsSync } from "node:fs";
import path from "node:path";
import { openCheckpoint } from "../../../lib/archive/checkpoint.js";

const [dir, syncDir, holdMs] = process.argv.slice(2);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
while (!existsSync(path.join(syncDir, "go"))) await sleep(2);
try {
  const checkpoint = await openCheckpoint(dir, { clinicId: "north" });
  process.stdout.write("GOT\n");
  await sleep(Number(holdMs));
  await checkpoint.release();
} catch (error) {
  process.stdout.write(`NO ${error.code ?? "error"}\n`);
}
