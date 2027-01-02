# Analysis #264 (consistency across spec, plan, tasks and tests)

| AC | Requirement | Unit (`test/fixture-phases.test.js`) | Integration (`test/conversation-viewer-fixture.test.js`) | E2E (`test/conversation-viewer-fixture-e2e.test.js` plus the browser file) |
| --- | --- | --- | --- | --- |
| AC1 identify and bound, with actionable output | FR1, FR2, FR3, FR6 | deadline, message, sanitization, signal abort, runner cancellation, reverse bounded cleanup, failed-phase wrap | stalled sign-in: phase named, request closed *before* cleanup, ports refused, directories gone; stalled `store.close()`; truncated `call()`; truncated `/authorize` | stalled entry point exits in about 1 s with `phase "sign-in"` and an empty `TMPDIR` |
| AC2 deterministic regression for the failure path | FR4, FR6 | n/a | held and truncated `/authorize` (no timing guess) | `VET_TEST_CONVERSATION_FIXTURE_STALL=sign-in` at the normal entry point |
| AC3 three levels | FR5 | 6 tests | 4 tests | 1 test, plus the 4 unchanged real-Chrome tests |

Consistency notes:
- The tests map to every FR. No FR lacks a test, and no test lacks an FR.
- Deadlines are as follows:
  - pre-Chrome phases: 10 s by default;
  - Chrome: 35 s, above its unchanged 30-second limit;
  - cleanup: 5 s per resource;
  - the node:test timeout (45 s) cancels through `t.signal`.
  Together these keep setup inside the existing test budget. No retry was added.
- Boundary with #262: Chrome arguments, `--virtual-time-budget=15000` and the 30-second limit are unchanged. The launch is one function, `loadPage({ url, profile, signal })` in `test/helpers/conversationViewerFixture.js`, which is where the shared runner plugs in. Its only addition is the `signal`, which kills Chrome on cancellation.
- No production file changed. The data is synthetic, and there are no provider or staging calls.
- Residual risk:
  - If `createTempStore()` itself stalls, it can leave its directory behind, because the directory is created inside the helper before its path is known. Cleanup is still bounded, and the phase is named.
  - A work function that ignores its signal keeps running after its phase fails. Its resources are still released by cleanup.
