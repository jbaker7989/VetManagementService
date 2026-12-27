// #266 AC6/AC5 integration: a valid SEQUENTIAL reacquisition, asserted on its own so it is never miscounted as a second
// owner (the C3R #18 false positive). Real separate archiver processes on a real checkpoint directory; nothing is mocked.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classifyTrial, lockExists, lockFileOf, runHeldRace, staleLockDir } from "./helpers/staleLockRace.js";

test("266 integration (AC6/AC5): after the race winner releases, a fresh archiver process acquires the lock", async (t) => {
  const dir = await staleLockDir(t, { pid: 2 ** 22 + 26605 });
  const stale = readFileSync(lockFileOf(dir), "utf8");
  const race = await runHeldRace(t, dir, 4);
  assert.equal(classifyTrial(race), "one", JSON.stringify(race));
  assert.equal(lockExists(dir), false, "the winner's rightful release frees the lock");
  const later = await runHeldRace(t, dir, 1);
  assert.deepEqual(later.map((report) => report.r), ["GOT"], "a fresh process acquires after the release");
  assert.equal(classifyTrial([...race, ...later]), "sequential", "the two acquisitions never overlapped: a valid reacquisition, not a breach");
  assert.equal(lockExists(dir), false);
  assert.equal(JSON.parse(stale).token, undefined, "the race started from a legacy (tokenless) stale record, which stays reclaimable");
});
