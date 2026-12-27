// #266: a REAL separate archiver process that holds a directory checkpoint handle (lib/archive/checkpoint.js
// openCheckpoint) and acts only on command files, so a test can interleave several processes in an exact order.
// Usage: node checkpoint-owner-child.js <checkpointDir> <syncDir>
// It writes <syncDir>/ready, then for n = 1, 2, ... waits for <syncDir>/cmd-<n> ("acquire" | "release" | "exit") and
// answers in <syncDir>/done-<n> with one JSON object: {"r":"GOT"} | {"r":"NO <code>"} | {"r":"RELEASED"}.
// "release" calls release() on the most recent handle again even after it was released (the stale handle under test).
// Nothing is mocked.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openCheckpoint } from "../../lib/archive/checkpoint.js";

const [dir, syncDir] = process.argv.slice(2);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Answers appear atomically (write + rename), so the parent never reads a partial file.
const answer = (n, value) => {
  const file = path.join(syncDir, `done-${n}`);
  writeFileSync(`${file}.tmp`, JSON.stringify(value));
  renameSync(`${file}.tmp`, file);
};

let handle = null;
writeFileSync(path.join(syncDir, "ready"), String(process.pid));
for (let n = 1; ; n += 1) {
  const file = path.join(syncDir, `cmd-${n}`);
  while (!existsSync(file)) await sleep(1);
  const command = readFileSync(file, "utf8");
  if (command === "exit") { answer(n, { r: "EXIT" }); break; }
  try {
    if (command === "acquire") {
      handle = await openCheckpoint(dir, { clinicId: "north" });
      answer(n, { r: "GOT" });
    } else if (command === "release") {
      await handle.release();
      answer(n, { r: "RELEASED" });
    } else {
      answer(n, { r: "NO unknown-command" });
    }
  } catch (error) {
    answer(n, { r: `NO ${error.code ?? "error"}` });
  }
}
