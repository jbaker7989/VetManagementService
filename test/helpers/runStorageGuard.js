import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findUnexpectedWrites, readWriteRecords, reportUnexpectedWrites } from "../../scripts/check-storage-writes.js";

const directory = await mkdtemp(path.join(os.tmpdir(), "vet-storage-guard-"));
const log = path.join(directory, "writes.ndjson");
const cwd = fileURLToPath(new URL("../..", import.meta.url));
const preload = new URL("./fsWriteRecorder.js", import.meta.url).href;
try {
  const npm = process.env.npm_execpath;
  const child = spawn(npm ? process.execPath : "npm", npm ? [npm, "test"] : ["test"], {
    cwd, stdio: "inherit", env: {
      ...process.env,
      npm_config_cache: path.join(directory, "npm-cache"),
      VET_FS_RECORD: log,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${preload}`].filter(Boolean).join(" "),
    },
  });
  const [code] = await once(child, "close");
  const records = await readWriteRecords(log);
  if (!records.length) throw new Error("No filesystem writes were recorded during npm test");
  const unexpected = findUnexpectedWrites(records);
  if (unexpected.length) reportUnexpectedWrites(unexpected);
  else console.log(`Storage write check passed (${records.length} records).`);
  process.exitCode = code === 0 && unexpected.length === 0 ? 0 : 1;
} finally {
  await rm(directory, { recursive: true, force: true });
}
