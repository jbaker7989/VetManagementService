# Converge #264

Base: `origin/main` `afb9b0f`. Commits:
- `1d86603` seam (verbatim extraction and the controlled sign-in stall);
- `a3a5cc8` red;
- `0dab7a6` fix;
- `f9d170d` a stronger cancellation assertion, with its mutation check;
- `7867a8d` red for the truncated-response edge;
- `d7132f6` fix for it.

## Acceptance criteria

- [x] AC1 Identify the unresolved fixture operation, bound its wait and produce actionable failure output.
  - The unbounded operations were the test-side sign-in requests and the after-hook chain, whose first hook is `store.close()`, serialized behind the authority queue. node:test runs hooks in FIFO order, and a hook that never settles stops the rest (`evidence/after-hook-order.log`).
  - Every phase now has a deadline, cancellation and a sanitized diagnostic. For example: `conversation-viewer fixture phase "sign-in" did not settle within 500 ms (step: GET /authorize); completed: store 54 ms, oidc-provider 11 ms, app-server 9 ms`.
  - Cleanup is bounded for each resource and runs in reverse order.
- [x] AC2 Deterministic regression: held and truncated `/authorize` faults in the fixture OIDC provider, used through both the actual fixture and its normal entry point.
- [x] AC3 Unit (6), integration (4) and e2e (1 new, plus 4 real-Chrome success tests).

## Red evidence (`evidence/red.log`, `evidence/red-truncated.log`)

- Unit: `ERR_MODULE_NOT_FOUND` for `fixturePhases.js`. Later, `actual: 'FIXTURE_RESPONSE_INCOMPLETE', expected: 'FIXTURE_PHASE_FAILED'`.
- Integration: `fixture did not settle within 5000 ms (status pending)` in both tests. An earlier run that asserted before running the hooks reproduced F3 itself: the file never exited while its servers were listening, and the run was stopped.
- Truncated edge: `call() did not settle within 2000 ms (status pending)`, and the fixture stayed pending.
- E2E: `the browser test did not exit within 25000 ms`.

## Green evidence (`evidence/green.log`, `evidence/green-truncated.log`, final run at `7867a8d` plus the fix, identical to `d7132f6`)

- Focused: 11 tests, 11 pass.
- Real Chrome (macOS Google Chrome): `node --test test/browser/conversation-viewer.browser.test.js`, 4 tests, 4 pass.
- Bounded failure path at the entry point: `sign-in` fails in about 1.2 s and `sign-in-truncated` in about 0.7 s, each with the phase named and no `FIXTURE_CLEANUP_INCOMPLETE`.
- Consumers of the touched helpers:
  - 66 `test/*.test.js` files: 506 tests, 494 pass, 0 fail, 12 skipped (PostgreSQL tests with no `VET_PG_TEST_URL`);
  - 4 browser files: 7 tests, 7 pass.
- Storage write guard on the new tests: 0 unexpected out of 101 records.
- `node scripts/audit-gate.js`: exit 0. `git diff --check origin/main`: clean.
- Mutation: dropping the sign-in `signal` fails 2 of 2 integration tests.

## Findings

- F1 (not caused by #264; not filed): `test/agent-handoff-e2e.test.js` "56 e2e AC1-AC5 / 254 e2e AC1/AC4 … bounded hop tree" failed 1 time in 9 on this branch under host load 20–70. It passed 8 times on this branch and 6 of 6 times on `origin/main`. That file does not pass `signal` or `stallPaths`, so the #264 edits are inert on its path. Its `bill-draft` 2-second hop timer is load sensitive. The final consumer run passed.
- F2: Codex's truncated-response edge in `call()` is fixed here (FR6). It is a reproducible defect distinct from F3.

## Not run here

The validator owns the full `npm test`, the PostgreSQL suite, the replays, Docker, the full browser suite on Linux CI, and the 20-run gate, which belongs to #262.

## Integration-load revision

- Codex's combined run at `48f2d29` (load about 68) failed 3 of the #264 tests. The global 300/500 ms test deadline cut off the ordinary `store` phase. The store-close test then stopped before its seam, so cleanup fulfilled.
- Reproduced with 16 CPU burners: sign-in was cut off at `GET /auth/login` (`evidence/load-repro.log`).
- Red: 6 failures with the expected messages (`evidence/red-stall-deadline.log`).
- Green: 14/14 in each of 5 repeats with 16 burners (load 65–79); real Chrome 4/4. The entry-point stall takes about 2.5 s and the truncated case about 1.3 s, each with the phase named.
  - The 66 consumers ran 506 tests: 494 pass, 0 fail, 12 skipped.
  - The browser consumers passed 6 of 7 once. The audit-history paging test then passed 3/3 on the branch and 3/3 on `origin/main`; it is tracked in #381.
  - The audit gate and diff check are clean.
