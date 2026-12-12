import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readdir } from "node:fs/promises";
import os from "node:os"; import path from "node:path";
const CHILD = new URL("../../../../../test/helpers/review-child.js", import.meta.url).pathname;
let failures = 0;
for (let round = 0; round < 20; round++) {
  const root = await mkdtemp(path.join(os.tmpdir(), "race-")); const dir = path.join(root, "memory"); await mkdir(dir);
  await writeFile(path.join(dir, "patients.json"), JSON.stringify([{ id: "p-0001", name: "Synthetic", species: "cat" }]));
  await writeFile(path.join(dir, "visits.json"), "[]");
  const startAt = Date.now() + 300;
  const runs = await Promise.all(Array.from({ length: 4 }, () => new Promise((res) => {
    const c = spawn(process.execPath, [CHILD, dir, "open", JSON.stringify({ startAt })]); let o = "", e = "";
    c.stdout.on("data", (d) => o += d); c.stderr.on("data", (d) => e += d); c.on("close", (code) => res({ code, o: o.trim(), e: e.trim() }));
  })));
  const bad = runs.filter((r) => r.code !== 0);
  const dirs = (await readdir(path.join(dir, "backups")).catch(() => [])).filter((n) => n.startsWith("legacy-import-"));
  if (bad.length || dirs.length !== 1) failures++;
  console.log(`round ${round}: failed=${bad.length} retainedDirs=${dirs.length}`, bad.map((r) => r.o + " " + r.e.slice(0, 300)).join(" | "));
}
console.log("rounds with failure:", failures);
