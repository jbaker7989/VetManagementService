// Probe seam: each write of a retained copy waits VET_PROBE_SLOW_MS first (async, so the event loop stays free).
import path from "node:path";
import { promises as fsp } from "node:fs";
const ms = Number(process.env.VET_PROBE_SLOW_MS || 0);
if (ms) {
  const hit = (target) => /legacy-import-/.test(path.basename(path.dirname(String(target))));
  const { writeFile, open } = fsp;
  const wait = () => new Promise((r) => setTimeout(r, ms));
  fsp.writeFile = async function (target, ...rest) { if (hit(target)) await wait(); return writeFile.call(this, target, ...rest); };
  fsp.open = async function (target, ...rest) { if (hit(target)) await wait(); return open.call(this, target, ...rest); };
}
