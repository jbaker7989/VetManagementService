import crypto from "node:crypto";
import { promises as fs, renameSync, rmSync, writeFileSync } from "node:fs";

export async function readJson(path) {
  try {
    const raw = await fs.readFile(path, "utf8");
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

// Unique temporary names keep concurrent writers (several processes share a clinic volume) from colliding.
const temporaryPath = (path) => `${path}.${process.pid}-${crypto.randomBytes(4).toString("hex")}.tmp`;
const serialize = (data) => JSON.stringify(data, null, 2) + "\n";

// Rename is atomic, so a crash mid-write leaves the old file intact instead of a truncated one.
export async function writeJson(path, data) {
  const tmp = temporaryPath(path);
  try {
    await fs.writeFile(tmp, serialize(data), "utf8");
    await fs.rename(tmp, path);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
}

// Synchronous variant used while the storage authority holds its write lock (compatibility projections).
export function writeJsonSync(path, data) {
  const tmp = temporaryPath(path);
  try {
    writeFileSync(tmp, serialize(data), "utf8");
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}
