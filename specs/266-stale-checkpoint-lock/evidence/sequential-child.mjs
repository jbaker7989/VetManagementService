import { existsSync } from "node:fs";
import path from "node:path";
const { openCheckpoint } = await import(new URL("../../../lib/archive/checkpoint.js", import.meta.url));
const [dir, syncDir, holdMs] = process.argv.slice(2);
const now = () => performance.timeOrigin + performance.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bootAt = now();
while (!existsSync(path.join(syncDir, "go"))) await sleep(2);
const goSeenAt = now();
try {
  const c = await openCheckpoint(dir, { clinicId: "north" });
  const got = now();
  await sleep(Number(holdMs));
  const rel = now();
  await c.release();
  process.stdout.write(JSON.stringify({ r: "GOT", bootAt, goSeenAt, got, rel }) + "\n");
} catch (e) {
  process.stdout.write(JSON.stringify({ r: "NO " + (e.code ?? "error"), bootAt, goSeenAt, at: now() }) + "\n");
}
