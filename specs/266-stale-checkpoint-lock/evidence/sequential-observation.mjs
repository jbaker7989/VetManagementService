import { spawn } from "node:child_process";
import os from "node:os"; import path from "node:path";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
const CHILD = new URL("./sequential-child.mjs", import.meta.url).pathname;
const [trials, procs, hold, load] = process.argv.slice(2).map(Number);
const hogs = Array.from({ length: load }, () => spawn(process.execPath, ["-e", "for(;;){}"], { stdio: "ignore" }));
const run = (args) => new Promise((res) => { const c = spawn(process.execPath, [CHILD, ...args], { env: { ...process.env } }); let o = ""; c.stdout.on("data", (d) => o += d); c.on("close", () => res(o.trim())); });
let multi = 0, overlap = 0, late = 0;
for (let t = 0; t < trials; t++) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "l266-")); const sync = await mkdtemp(path.join(os.tmpdir(), "l266s-"));
  await writeFile(path.join(dir, "north.lock"), JSON.stringify({ pid: 2 ** 22 + 12345 + t, host: os.hostname(), at: "x" }));
  const kids = Array.from({ length: procs }, () => run([dir, sync, String(hold)]));
  await new Promise((r) => setTimeout(r, 400));
  const goAt = performance.timeOrigin + performance.now();
  await writeFile(path.join(sync, "go"), "1");
  const out = (await Promise.all(kids)).map((l) => JSON.parse(l));
  if (out.some((o) => o.bootAt > goAt)) late++;
  const gots = out.filter((o) => o.r === "GOT").sort((a, b) => a.got - b.got);
  if (gots.length > 1) {
    multi++;
    for (let i = 1; i < gots.length; i++) if (gots[i].got < gots[i - 1].rel) overlap++;
    console.log(`trial ${t}:`, JSON.stringify(gots.map((g) => ({ got: (g.got - goAt).toFixed(1), rel: (g.rel - goAt).toFixed(1), seen: (g.goSeenAt - goAt).toFixed(1) }))));
  }
  await rm(dir, { recursive: true, force: true }); await rm(sync, { recursive: true, force: true });
}
hogs.forEach((h) => h.kill());
console.log({ trials, procs, hold, load, multiGot: multi, overlappingHolders: overlap, trialsWithLateStarter: late });
