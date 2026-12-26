// #231 unit: a provider breaker's half-open trial is settled only by the attempt admitted as that trial. acquire()
// returns a single-use attempt token (or null); success, failure and release take it. Completions from an older breaker
// generation never close, reopen, release or re-time a newer trial. Fake clock; no model, network or clinic data.
import test from "node:test";
import assert from "node:assert/strict";
import { BREAKER_DEFAULTS, createBreaker } from "../lib/agents/providerPool.js";

const clock = (start = 1_000_000) => { let t = start; const now = () => t; now.advance = (ms) => { t += ms; }; return now; };
const { baseBackoffMs: BASE, maxBackoffMs: MAX, consecutiveFailures: TRIP } = BREAKER_DEFAULTS;

// The backoff now in force, measured from outside: how long until the open breaker is due for a trial.
function waitForTrial(breaker, now, step = 500) {
  let waited = 0;
  while (!breaker.available()) { now.advance(step); waited += step; if (waited > MAX * 2) throw new Error("never due"); }
  return waited;
}
function trip(breaker, why = "server_error") {
  for (let i = 0; i < TRIP; i++) breaker.failure(breaker.acquire(), why);
  assert.equal(breaker.snapshot().state, "open");
}

// A breaker with one slow request admitted while closed, then opened, with its backoff already doubled once by a failed
// trial (so a reset to the base value is visible), and a second half-open trial now pending.
function pendingTrial() {
  const now = clock();
  const breaker = createBreaker({ now });
  const old = breaker.acquire();
  assert.ok(old, "admitted while closed");
  assert.equal(old.trial, false);
  trip(breaker);
  assert.equal(waitForTrial(breaker, now), BASE);
  breaker.failure(breaker.acquire(), "timeout"); // the first trial failed: the backoff doubles
  assert.equal(waitForTrial(breaker, now), BASE * 2);
  const trial = breaker.acquire();
  assert.ok(trial);
  assert.equal(trial.trial, true);
  assert.equal(breaker.snapshot().state, "half-open");
  return { now, breaker, old, trial };
}
const stillPending = (breaker, label) => {
  assert.equal(breaker.snapshot().state, "half-open", `${label}: the trial is still pending`);
  assert.equal(breaker.acquire(), null, `${label}: no second trial is admitted`);
  assert.equal(breaker.available(), false, `${label}: other requests skip this provider`);
};

test("#231 unit AC1/AC2: a stale success while the trial is pending leaves it half-open with its backoff unchanged", () => {
  const { now, breaker, old, trial } = pendingTrial();
  assert.equal(breaker.success(old), false, "the stale success is not counted");
  stillPending(breaker, "stale success");
  assert.equal(breaker.failure(trial, "timeout"), true, "the trial's own failure settles it");
  assert.equal(breaker.snapshot().state, "open");
  assert.equal(waitForTrial(breaker, now), BASE * 4, "the backoff kept doubling: the stale success did not reset it");
});

test("#231 unit AC1/AC2: a stale failure while the trial is pending neither reopens nor re-times it", () => {
  const { now, breaker, old, trial } = pendingTrial();
  assert.equal(breaker.failure(old, "server_error"), false);
  stillPending(breaker, "stale failure");
  assert.equal(breaker.success(trial), true, "the trial's own success closes it");
  assert.deepEqual([breaker.snapshot().state, breaker.snapshot().reason], ["closed", null]);
  trip(breaker);
  assert.equal(waitForTrial(breaker, now), BASE, "after recovery the backoff starts again from the base value");
});

test("#231 unit AC1/AC2: a stale release while the trial is pending does not free the trial for another caller", () => {
  const { now, breaker, old, trial } = pendingTrial();
  assert.equal(breaker.release(old), false);
  stillPending(breaker, "stale release");
  assert.equal(breaker.failure(trial, "server_error"), true);
  assert.equal(waitForTrial(breaker, now), BASE * 4);
});

test("#231 unit AC1: the trial's own release frees it for the next caller; its token is then spent", () => {
  const { breaker, trial } = pendingTrial();
  assert.equal(breaker.release(trial), true);
  assert.equal(breaker.snapshot().state, "open");
  assert.equal(breaker.available(), true, "due again at once: no verdict was reached");
  const next = breaker.acquire();
  assert.equal(next.trial, true);
  for (const reuse of [() => breaker.success(trial), () => breaker.failure(trial, "timeout"), () => breaker.release(trial)]) {
    assert.equal(reuse(), false, "a released trial token cannot settle the next trial");
    stillPending(breaker, "reused released token");
  }
  assert.equal(breaker.success(next), true);
  assert.equal(breaker.snapshot().state, "closed");
});

test("#231 unit AC1: a token settles once; using it again changes nothing", () => {
  const now = clock();
  const breaker = createBreaker({ now });
  trip(breaker);
  waitForTrial(breaker, now);
  const trial = breaker.acquire();
  assert.equal(breaker.success(trial), true);
  assert.equal(breaker.success(trial), false, "second success ignored");
  assert.equal(breaker.failure(trial, "timeout"), false, "a later failure on the spent token cannot reopen the circuit");
  assert.equal(breaker.release(trial), false);
  assert.equal(breaker.snapshot().state, "closed");
  const closed = breaker.acquire();
  for (let i = 0; i < TRIP + 2; i++) breaker.failure(closed, "timeout");
  assert.equal(breaker.snapshot().state, "closed", "one closed attempt is one failure, however often it is reported");
});

test("#231 unit AC1: a missing or foreign token throws instead of being silently accepted", () => {
  const breaker = createBreaker({ now: clock() });
  const other = createBreaker({ now: clock() });
  const foreign = other.acquire();
  for (const bad of [undefined, null, true, "timeout", {}, { trial: true, generation: 0 }, foreign]) {
    assert.throws(() => breaker.success(bad), TypeError);
    assert.throws(() => breaker.failure(bad, "timeout"), TypeError);
    assert.throws(() => breaker.release(bad), TypeError);
  }
  assert.throws(() => breaker.failure("timeout"), TypeError, "the old failure(reason) call shape is refused");
  assert.equal(breaker.snapshot().state, "closed");
  assert.equal(other.success(foreign), true, "the token still works on its own breaker");
  const token = breaker.acquire();
  assert.ok(Object.isFrozen(token), "a token cannot be edited into a trial");
});

test("#231 unit AC2: generation 1 completions cannot settle the generation 2 trial", () => {
  const now = clock();
  const breaker = createBreaker({ now });
  const closedGen = Array.from({ length: 3 }, () => breaker.acquire());
  const startGeneration = closedGen[0].generation;
  trip(breaker);
  waitForTrial(breaker, now);
  const first = breaker.acquire();
  assert.ok(first.generation > startGeneration, "a trial belongs to a newer generation than the closed circuit");
  assert.equal(breaker.failure(first, "timeout"), true, "trial 1 fails: the breaker reopens");
  assert.equal(waitForTrial(breaker, now), BASE * 2);
  const second = breaker.acquire();
  assert.ok(second.generation > first.generation, "the reopened breaker admits a trial of a newer generation");
  assert.equal(breaker.success(first), false, "late duplicate from trial 1");
  assert.equal(breaker.success(closedGen[0]), false);
  assert.equal(breaker.failure(closedGen[1], "connection"), false);
  assert.equal(breaker.release(closedGen[2]), false);
  stillPending(breaker, "generation 1 completions");
  assert.equal(breaker.failure(second, "server_error"), true);
  assert.equal(waitForTrial(breaker, now), BASE * 4);
});

test("#231 unit AC2: many overlapping closed attempts finishing in any order during the trial leave it pending", () => {
  const now = clock();
  const breaker = createBreaker({ now });
  const overlapping = Array.from({ length: 20 }, () => breaker.acquire());
  for (let i = 0; i < TRIP; i++) breaker.failure(overlapping[i], "server_error");
  assert.equal(breaker.snapshot().state, "open");
  waitForTrial(breaker, now);
  const trial = breaker.acquire();
  const settle = [(t) => breaker.success(t), (t) => breaker.failure(t, "timeout"), (t) => breaker.release(t)];
  for (const [i, token] of overlapping.slice(TRIP).reverse().entries()) {
    assert.equal(settle[i % 3](token), false);
    stillPending(breaker, `overlapping attempt ${i}`);
  }
  assert.equal(breaker.success(trial), true);
  assert.equal(breaker.snapshot().state, "closed");
});

test("#231 unit AC3: a trial that times out keeps the published backoff (doubling, capped at 5 minutes)", () => {
  const now = clock();
  const breaker = createBreaker({ now });
  const stale = breaker.acquire();
  trip(breaker, "timeout");
  const waits = [];
  for (let i = 0; i < 7; i++) {
    waits.push(waitForTrial(breaker, now, 1000));
    const trial = breaker.acquire();
    assert.equal(breaker.success(stale), false, "a stale success never interrupts the sequence");
    assert.equal(breaker.failure(trial, "timeout"), true);
  }
  assert.deepEqual(waits, [15_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
});

// Decision (plan.md D2): only evidence from the current closed generation counts toward the failure window. A request
// admitted before the circuit last opened reports on a provider state a successful trial has since disproved.
test("#231 unit decision D2: a late failure from an earlier closed generation does not count toward the new window", () => {
  const now = clock();
  const breaker = createBreaker({ now });
  const sameGeneration = breaker.acquire();
  const earlier = Array.from({ length: TRIP }, () => breaker.acquire());
  assert.equal(breaker.failure(sameGeneration, "server_error"), true, "a slow failure in the same closed generation still counts");
  for (let i = 0; i < TRIP - 1; i++) breaker.failure(breaker.acquire(), "server_error");
  assert.equal(breaker.snapshot().state, "open", "the same-generation late failure was the first of the five");
  waitForTrial(breaker, now);
  assert.equal(breaker.success(breaker.acquire()), true, "recovered: a new closed generation");
  for (let i = 0; i < TRIP - 1; i++) breaker.failure(breaker.acquire(), "server_error");
  for (const token of earlier) assert.equal(breaker.failure(token, "server_error"), false, "earlier-generation failure not counted");
  assert.equal(breaker.snapshot().state, "closed", "four current failures plus five stale ones stay closed");
  assert.equal(breaker.success(earlier[0]), false, "nor does an earlier-generation success reset the count");
  breaker.failure(breaker.acquire(), "server_error");
  assert.equal(breaker.snapshot().state, "open", "the fifth current-generation failure opens it");
});
