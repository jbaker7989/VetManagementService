# #233 Deterministic agent-workflow approval test

**Issue:** [#233](https://github.com/jbaker7989/VetManagementService/issues/233) · **Round:** 15 · **Priority:** P2 · **Points:** 1
**Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-15.md`, section "#233 Deterministic agent-workflow approval test". #233 owns `test/agent-workflow-integration.test.js` and any helper it adds. It changes no production code.

## Story
As a maintainer, I want the agent-workflow approval test to verify competing outcomes deterministically so a slow runner does not fail before it can exercise rejection, cancellation and expiry.

## Acceptance criteria
Issue criteria verbatim (I1 to I3), followed by the round plan's traceable criteria (AC1 to AC3). AC*n* refines I*n*.

- **I1** Replace the short observation window and 148 ms sleep with explicit proposal-recorded and decision barriers plus a controlled expiry clock.
- **I2** Verify both competing orders. Each proposal gets one terminal audit event, and the losing decision produces no record mutation.
- **I3** The test passes with deliberately delayed observation and in a loaded repeat run.

- **AC1** Replace the short observation window and the 148 ms sleep with explicit barriers (proposal recorded, decision made) and a controlled expiry clock. Use the gate's injected `now` where it is supported, as #217 did for the durable-state tests.
- **AC2** Verify both orders of the race explicitly: approve before expiry, and expiry before approve.
  - Each proposal gets exactly one terminal audit event.
  - The losing decision changes no record.
- **AC3** The test passes with deliberately delayed observation, for example a preload that delays timers by 400 ms as in the issue, and in a repeated run under load.
  - Record the command, the run count (at least 100) and the load.
  - Keep the first failure if there is one.

## Required automated tests (issue)
- **Unit:** the deterministic clock and deadline boundary used by the harness (just before, at, and after expiry).
- **Integration:** both orderings against the real SQLite authority, inspecting the durable terminal and saved records.
- **End-to-end:** a normal chat or approval endpoint driven through the two outcome orders with a scripted model, verifying the final record and audit state.

## Root cause (confirmed by reproduction)
The old test gave the gate a real 150 ms TTL. Its three proposals were observed by a 5 ms polling loop (`waitFor`) that needed to see all three pending at once; if the first poll callback ran more than 150 ms late, every proposal had already expired and the test failed with `timed out waiting for three proposals` (red.log). The race half slept a real 148 ms against the same 150 ms TTL and accepted either outcome, so it never verified a specific order. Production code is not at fault: expiry, decisions and the single-claim latch behaved correctly in every reproduction.
