// #266 evidence: node barrier-trials.mjs <trials> <procs> <busyLoops> <jitterMaxMs>
import { spawn } from "node:child_process";
import os from "node:os"; import path from "node:path";
import { readdirSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
const CHILD = new URL("./barrier-child.mjs", import.meta.url).pathname;
const [trials, procs, load, jitter] = process.argv.slice(2).map(Number);
const hogs = Array.from({ length: load }, () => spawn(process.execPath, ["-e", "for(;;){}"], { stdio: "ignore" }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tally = { trials, procs, load, jitter, exactlyOneGot: 0, overlap: 0, zeroGot: 0, otherOutcome: 0 };
const started = Date.now();
for (let t = 0; t < trials; t++) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "l266b-")); const sync = await mkdtemp(path.join(os.tmpdir(), "l266bs-"));
  await writeFile(path.join(dir, "north.lock"), JSON.stringify({ pid: 2 ** 22 + 12345 + t, host: os.hostname(), at: "2026-12-12T00:00:00.000Z" }));
  let exited = 0;
  const kids = Array.from({ length: procs }, () => new Promise((res) => {
    const c = spawn(process.execPath, [CHILD, dir, sync, String(jitter)]); let o = "";
    c.stdout.on("data", (d) => { o += d; }); c.on("close", () => { exited++; res(o.trim()); });
  }));
  while (readdirSync(sync).filter((f) => f.startsWith("ready-")).length < procs) await sleep(2);
  await writeFile(path.join(sync, "go"), "1");
  // Release the winner only once every non-winner has exited (or nobody won).
  for (;;) {
    const got = readdirSync(sync).filter((f) => f.startsWith("got-")).length;
    if (exited + got >= procs && (got === 0 || exited >= procs - got)) break;
    await sleep(2);
  }
  await writeFile(path.join(sync, "release"), "1");
  const out = await Promise.all(kids);
  const gots = out.filter((l) => l === "GOT").length;
  if (gots === 1 && out.every((l) => l === "GOT" || l === "NO ARCHIVE_LOCKED")) tally.exactlyOneGot++;
  else if (gots > 1) { tally.overlap++; console.log(`trial ${t} OVERLAP`, JSON.stringify(out)); }
  else if (gots === 0) { tally.zeroGot++; console.log(`trial ${t} zero`, JSON.stringify(out)); }
  else { tally.otherOutcome++; console.log(`trial ${t} other`, JSON.stringify(out)); }
  await rm(dir, { recursive: true, force: true }); await rm(sync, { recursive: true, force: true });
}
hogs.forEach((h) => h.kill());
console.log(JSON.stringify({ ...tally, seconds: Math.round((Date.now() - started) / 1000) }));
