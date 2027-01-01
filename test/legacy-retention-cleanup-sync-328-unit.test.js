import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { retainLegacySources } from "../lib/storage/legacyImport.js";
import { observeLegacyRetention } from "./helpers/legacyRetentionCleanupFaults.mjs";

const bytes = Buffer.from("[]");
const files = [{ name: "patients.json", bytes, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }];
const stamp = "2026-12-28T00-00-00.000Z";

async function runFailedRetention(t, syncErrors) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-328-unit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const backupDir = path.join(dir, "backups");
  const observer = observeLegacyRetention(backupDir, { syncErrors });
  let failure;
  try {
    await assert.rejects(retainLegacySources(files, backupDir, stamp), (error) => {
      failure = error;
      return error.code === "EIO";
    });
  } finally { observer.restore(); }
  return { failure, events: observer.events };
}

test("#328 U1 AC1/AC3: a failed publish sync removes the renamed entry before syncing its parent again", async (t) => {
  const { failure, events } = await runFailedRetention(t, ["EIO"]);
  assert.deepEqual(events, ["rename", "sync:1", "remove", "sync:0"]);
  assert.equal(failure.retentionCleanup, undefined);
});

test("#328 U2 AC1/AC3: a failed cleanup sync keeps the primary error and records only phase and code", async (t) => {
  const { failure, events } = await runFailedRetention(t, ["EIO", "ENOSPC"]);
  assert.deepEqual(failure.retentionCleanup, { phase: "renamed", code: "ENOSPC" });
  assert.deepEqual(events, ["rename", "sync:1", "remove", "sync:0"]);
});
