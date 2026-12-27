// #266 AC6 unit: the held-winner race harness (test/helpers/staleLockRace.js) tells two simultaneous owners apart from
// a valid sequential reacquisition after release. The fixtures are the exact schedules recorded from the old C3R #18
// design (specs/266-stale-checkpoint-lock/evidence/sequential-observation.log, ms after `go`), which the old lifetime
// "exactly one GOT per trial" rule rejected although no two holders ever overlapped.
import test from "node:test";
import assert from "node:assert/strict";
import { classifyTrial, shouldRelease } from "./helpers/staleLockRace.js";

const got = (gotAt, relAt) => ({ r: "GOT", got: gotAt, rel: relAt });
const locked = { r: "NO ARCHIVE_LOCKED" };
const oldLifetimeRule = (reports) => reports.filter((report) => report.r === "GOT").length === 1;

test("266 unit (AC6): the trial classifier reports overlap only when a holder acquires before the previous holder released", () => {
  const recordedTrial4 = [got(80.8, 381.7), got(432.7, 733.5), locked, locked];
  const recordedTrial2 = [got(9.9, 61.3), got(90.5, 141.4), got(163.1, 213.7), got(236.5, 288.6), locked, locked, locked, locked];
  for (const trial of [recordedTrial4, recordedTrial2]) {
    assert.equal(oldLifetimeRule(trial), false, "the old C3R #18 rule fails this valid schedule (the false positive)");
    assert.equal(classifyTrial(trial), "sequential", "a later holder that acquired after the release is not a second owner");
  }
  assert.equal(classifyTrial([got(432.7, 733.5), got(80.8, 381.7), locked]), "sequential", "order of reports does not matter");
  assert.equal(classifyTrial([got(10, 300), got(299.9, 400), locked]), "overlap", "acquiring before the previous release is a breach");
  assert.equal(classifyTrial([got(10, 300), got(300, 400)]), "sequential", "acquiring at the release instant is sequential");
  assert.equal(classifyTrial([got(10, 300), locked, locked, locked]), "one");
  assert.equal(classifyTrial([locked, locked]), "none");
});

test("266 unit (AC6): the release barrier frees the winner only after every loser has returned", () => {
  assert.equal(shouldRelease({ procs: 4, exited: 0, holding: 1 }), false);
  assert.equal(shouldRelease({ procs: 4, exited: 2, holding: 1 }), false, "a loser is still contending");
  assert.equal(shouldRelease({ procs: 4, exited: 3, holding: 1 }), true, "every loser has returned");
  assert.equal(shouldRelease({ procs: 4, exited: 3, holding: 0 }), false, "nobody holds yet and one contender is still running");
  assert.equal(shouldRelease({ procs: 4, exited: 4, holding: 0 }), true, "nobody won: nothing to hold");
  assert.equal(shouldRelease({ procs: 1, exited: 0, holding: 1 }), true, "a lone contender has no losers to wait for");
  assert.equal(shouldRelease({ procs: 4, exited: 2, holding: 2 }), true, "two holders (a breach) are released once the rest returned, so the test can report it");
});
