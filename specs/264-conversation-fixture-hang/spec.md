# #264 Conversation viewer fixture: bounded setup and cleanup

Issue: [#264](https://github.com/jbaker7989/VetManagementService/issues/264) (P1, bug). Source: #243 converge finding F3. Nine parallel copies at load average above 225 left a `conversation-viewer` broken-chain fixture unresolved before Chrome. The process was idle and its servers were still listening after more than five minutes.

## Root cause (reproduced with synthetic fixtures)

The fixture in `test/browser/conversation-viewer.browser.test.js` on `origin/main` (`afb9b0f`) has three unbounded waits.

1. The test-side sign-in calls `call()` three times (`/auth/login`, the provider `/authorize`, `/auth/callback`). None of these calls has a deadline or cancellation, and the store, seeding and asset phases also have no deadline of their own. The only bound is the 45-second node:test timeout, and when it fires the output does not name the pending operation.
2. node:test runs `t.after` hooks in registration order, and a hook that never settles blocks the hooks after it. The first hook is `temp.close()`, which calls `store.close()`. That call queues behind the SQLite authority's serialize queue (`lib/storage/sqliteAuthority.js`, `close()`). If a setup operation on the store is still unresolved, `close()` waits forever, the provider and app servers are never closed, and the test file never exits. This matches "idle process, servers listening, 5+ min". See `evidence/after-hook-order.log`.
3. The relay closes without `closeAllConnections()`, so a keep-alive socket can hold `relay.close()` open.

F3 itself left no phase evidence, so which operation stalled at load average 225 cannot be proven after the fact. Items 1 and 2 are the reproducible mechanism: a silent wait, followed by a cleanup chain that never ends. After this fix, a recurrence reports its own phase and step.

Codex found a separate edge during review, and it is reproducible on `main`. The shared `call()` listened only for request errors, so a response that promised 40 bytes, sent 4 and closed never settled. This is a deterministic defect. It is not the historical F3 root cause, which lacked phase evidence. It is fixed by FR6.

## Requirements

- FR1 (AC1): Every fixture setup phase, from the store through the Chrome profile, runs under a named finite deadline. A stalled phase fails with an error that names the fixture, the phase, the deadline, the current sanitized step (method and path, with no query string, cookie or token) and the completed phases with their durations.
- FR2 (AC1): When a phase is cancelled because of its deadline or the node:test signal, the in-flight operation is aborted. For example, the test-side HTTP request is destroyed and Chrome is killed through `execFile`'s `signal`.
- FR3 (AC1): Cleanup releases every resource in reverse order. Each release has its own finite deadline, and one stalled or failed release does not block the others. The temporary directories are removed even if `store.close()` stalls. Incomplete cleanup fails the test with the name of each resource it did not release.
- FR4 (AC2): A deterministic, test-only controlled fixture forces the sign-in operation to stall. The OIDC fixture provider holds `/authorize` open, and `VET_TEST_CONVERSATION_FIXTURE_STALL=sign-in` exposes this seam at the normal entry point. Production code does not change.
- FR6 (AC1, AC2): `call()` rejects with `FIXTURE_RESPONSE_INCOMPLETE` when a response's socket closes before the body completes. The error gives the received and promised bytes, the method and the path. A phase whose work fails reports `FIXTURE_PHASE_FAILED` with the phase, step and completed phases, and keeps the cause. The phase deadline remains the fallback for a silent socket. `VET_TEST_CONVERSATION_FIXTURE_STALL=sign-in-truncated` exercises this edge.
- FR5 (AC3): The story adds at least one unit, one real integration and one normal-entry end-to-end test. The real-Chrome success path still passes.

## Out of scope

- Chrome virtual time and the shared browser runner belong to #262. The Chrome launch arguments, the virtual-time budget and the 30-second `execFile` limit stay unchanged.
- Production store, authority and OIDC code do not change.

## Integration-load revision (Codex, 48f2d29)

- FR7: The test-only short deadline applies only to the controlled stall, and only from deterministic readiness, meaning when the stalled `/authorize` reaches the provider (`provider.whenHeld()` triggers `tighten(stallMs)`). Ordinary phases keep 10 s, Chrome keeps 35 s, and ordinary cleanup keeps 5 s per resource. `VET_TEST_CONVERSATION_FIXTURE_PHASE_MS` is replaced by `VET_TEST_CONVERSATION_FIXTURE_STALL_MS`, with a default of 2 s. `cleanupMsFor` shortens only the named, controlled resource.
- FR8: The harness watchdogs (30 s for setup, 40 s for cleanup, 45 s for the e2e) exceed the fixture's own bounds, and a harness expiry is reported as a harness limit, not as a fixture result. The test asserts that the store-close seam was reached before it judges cleanup. A resource deferred after cleanup has begun is released at once.
