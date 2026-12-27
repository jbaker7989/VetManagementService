// #266 evidence only (not part of the suite). A real archiver process contending for the per-clinic directory lock
// through the public openCheckpoint. It signals ready, waits for go (plus optional jitter), and if it wins it holds
// the lock until the parent writes `release` -- which the parent does only after every other contender has exited.
// So any second GOT in a trial is an OVERLAPPING owner, not a later sequential acquisition.
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
const { openCheckpoint } = await import(new URL("../../../lib/archive/checkpoint.js", import.meta.url));
const [dir, sync, jitterMax] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
writeFileSync(path.join(sync, `ready-${process.pid}`), "1");
while (!existsSync(path.join(sync, "go"))) await sleep(1);
const jitter = Number(jitterMax) ? Math.random() * Number(jitterMax) : 0;
if (jitter) await sleep(jitter);
try {
  const c = await openCheckpoint(dir, { clinicId: "north" });
  process.stdout.write("GOT\n");
  writeFileSync(path.join(sync, `got-${process.pid}`), "1");
  while (!existsSync(path.join(sync, "release"))) await sleep(2);
  await c.release();
} catch (e) {
  process.stdout.write(`NO ${e.code ?? "error"}\n`);
}
