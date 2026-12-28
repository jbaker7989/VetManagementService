// #250 crash-window seam for tests only, loaded with `node --import`. When the process starts writing the retained
// copy named by VET_TEST_KILL_RETAINING (inside a legacy-import directory, staged or final), it kills itself with
// SIGKILL, so no cleanup runs: the state an operator's interrupted import leaves behind. Both write paths are covered
// (fs.promises.writeFile and fs.promises.open), so the seam does not depend on how retention writes.
import path from "node:path";
import { promises as fsp } from "node:fs";

const name = process.env.VET_TEST_KILL_RETAINING;
if (name) {
  const hit = (target) => path.basename(String(target)) === name && /legacy-import-/.test(path.basename(path.dirname(String(target))));
  const { writeFile, open } = fsp;
  fsp.writeFile = function (target, ...rest) { if (hit(target)) process.kill(process.pid, "SIGKILL"); return writeFile.call(this, target, ...rest); };
  fsp.open = function (target, ...rest) { if (hit(target)) process.kill(process.pid, "SIGKILL"); return open.call(this, target, ...rest); };
}
