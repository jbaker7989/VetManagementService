// #267 reproduction on the plan base (r22/plan 8aeeea2): plant a same-host lock record with a non-positive PID, run a
// real child contender through the public checkpoint API, and observe whether the malformed record is reclaimed.
// Usage: node specs/267-nonpositive-pid-lock/evidence/nonpositive-pid-repro.mjs   (synthetic data only)
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const checkpoint = pathToFileURL(path.join(ROOT, "lib/archive/checkpoint.js")).href;
const contender = `
  const { openCheckpoint } = await import(${JSON.stringify(checkpoint)});
  try { const h = await openCheckpoint(process.argv[1], { clinicId: "north" }); console.log("GOT"); await h.release(); }
  catch (e) { console.log("NO " + (e.code ?? e.message)); }`;

for (const sig of [-999999, -1, 0, 2 ** 31, 2 ** 53 + 2]) {
  let code;
  try { process.kill(sig, 0); code = "succeeds (signal 0 is only a probe)"; } catch (error) { code = error.code; }
  console.log(`process.kill(${sig}, 0) -> ${code}`);
}
for (const pid of [-999999, -1, 0, 2 ** 31, 2 ** 53 + 2]) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "vet-267-repro-"));
  const lock = path.join(dir, "north.lock");
  const planted = JSON.stringify({ pid, host: os.hostname(), at: "2026-12-27T00:00:00.000Z" });
  writeFileSync(lock, planted);
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", contender, dir], { encoding: "utf8", timeout: 30000 });
  const after = existsSync(lock) ? readFileSync(lock, "utf8") : null;
  const verdict = after === planted ? "lock unchanged" : after === null ? "planted record reclaimed (contender acquired, then released)" : "lock REPLACED (reclaimed)";
  console.log(`pid ${pid}: contender -> ${run.stdout.trim() || run.stderr.trim()}; ${verdict}`);
  rmSync(dir, { recursive: true, force: true });
}
