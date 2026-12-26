// #233 unit: the race harness's controlled clock and the approval deadline boundary (just before, at and after
// expiry), on the gate over memory state. No real authority, no HTTP and no real time.
import test from "node:test";
import assert from "node:assert/strict";
import { RACE_START, RACE_TTL_MS, controlledClock, raceGate } from "./helpers/approvalRace.js";

const store = { appendAuditEvent: async (input) => ({ ...input, eventId: `e-${input.action}-${input.requestId}` }) };
const propose = (race, name) => race.gate.propose("s-1", "upsert_patient", { name, species: "cat" }, "chat", { type: "staff", id: "vet-1", role: "veterinarian" });

test("233 unit (AC1): the controlled clock moves the injected now and fires mocked expiry timers only when it reaches them", (t) => {
  const clock = controlledClock({ mockTimers: t });
  assert.equal(clock.now(), RACE_START);
  const fired = [];
  setTimeout(() => fired.push("deadline"), 1000);
  clock.advance(999);
  assert.equal(clock.now(), RACE_START + 999);
  assert.deepEqual(fired, [], "one millisecond before the deadline the timer has not fired");
  clock.advance(1);
  assert.deepEqual(fired, ["deadline"], "at the deadline it fires, synchronously");
  clock.advanceClock(5000);
  assert.equal(clock.now(), RACE_START + 6000, "advanceClock moves only the durable clock");
  assert.equal(RACE_TTL_MS, 3_600_000, "the harness TTL is an hour, far beyond any real delay in a test");
});

test("233 unit (AC1): the proposal recorded barrier hands out ids in proposal order once each is decidable", async (t) => {
  const race = raceGate({ store, clock: controlledClock({ mockTimers: t }) });
  t.after(() => race.gate.releaseLocal());
  propose(race, "One Cat");
  propose(race, "Two Cat");
  const ids = [await race.recorded(), await race.recorded()];
  assert.deepEqual((await race.gate.list("s-1")).map((item) => item.id), ids);
  assert.equal(await race.gate.reject("s-1", ids[1], { type: "staff", id: "r-1", role: "admin" }), true);
  assert.equal(await race.settled(ids[1]), "rejected");
  assert.equal(race.terminalOf(ids[0]), null);
});

test("233 unit (AC1): the sweep deadline boundary: pending just before the deadline, due at it, and refused after", async () => {
  const clock = controlledClock();
  const race = raceGate({ store, clock });
  const outcome = propose(race, "Boundary Cat");
  const id = await race.recorded();
  clock.advanceClock(RACE_TTL_MS - 1);
  assert.deepEqual((await race.gate.list("s-1")).map((item) => item.id), [id], "just before: still pending");
  assert.equal(await race.gate.sweepExpired(), 0, "just before: the sweep takes nothing");
  clock.advanceClock(1);
  assert.deepEqual(await race.gate.list("s-1"), [], "at the deadline: no longer listed");
  assert.equal(await race.gate.sweepExpired(), 1, "at the deadline: due for the sweep");
  assert.equal(await race.settled(id), "expired");
  assert.deepEqual(await outcome, { approved: false, reason: "staff did not respond before the approval timeout" });
  clock.advanceClock(1);
  assert.equal(await race.gate.approve("s-1", id, { type: "staff", id: "r-1", role: "admin" }), false, "after: approval is refused");
  assert.equal(await race.gate.sweepExpired(), 0, "after: nothing is taken twice");
});

test("233 unit (AC1): the in-process timer boundary: one millisecond early nothing settles, at the deadline it expires once", async (t) => {
  const clock = controlledClock({ mockTimers: t });
  const race = raceGate({ store, clock });
  t.after(() => race.gate.releaseLocal());
  const outcome = propose(race, "Timer Cat");
  const id = await race.recorded();
  clock.advance(RACE_TTL_MS - 1);
  await race.gate.list("s-1");
  assert.equal(race.terminalOf(id), null);
  clock.advance(1);
  assert.equal(await race.settled(id), "expired");
  assert.match((await outcome).reason, /approval timeout/);
  assert.equal(await race.gate.sweepExpired(), 0);
});
