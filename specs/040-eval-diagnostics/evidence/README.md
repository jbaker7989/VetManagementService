# #40 evidence: RED/GREEN and AC map

Worker: Claude (developer). Base: plan commit `6505c0d` (main `0a342a7`). Node v24.20.0, npm 12.1.0, `npm ci` locked install. Local macOS. No paid/live provider calls; the E2E uses the deterministic synthetic scripted provider and is labelled synthetic. Paths in logs are normalized (`<worktree>`, `<tmp>`). Codex independent gates (full suites on the integrated branch, Docker, browser, review) are NOT claimed here.

## Logs

| Log | Phase | Command | Result |
| --- | --- | --- | --- |
| `red.log` | RED 1, tests only, modules absent | `node --test test/eval-diagnostics-{unit,integration,e2e}.test.js` | exit 1; all three files fail `ERR_MODULE_NOT_FOUND` for `lib/eval/diagnostics.js` |
| `red-behavior.log` | RED 2, export-only placeholders, unchanged runner/worker/CLI/scorer (commit `4a67565`) | same | exit 1; 19 tests, 0 pass, 19 fail for the expected reasons (no `diagnostics` on results, CLI rejects `--synthetic/--record-dir`, no `trace:` line, capture/redaction not implemented) |
| `green.log` | GREEN | same | exit 0; 19 tests, 19 pass |
| `regression-eval.log` | regression | `node --test test/eval-replay.test.js test/eval-scorer.test.js test/rx-eval.test.js` | exit 0; 17/17 |
| `replay-clinical.log` | regression | `npm run test:eval -- --replay` | exit 0; PASS 36 cases, capture 100%, safety 100% |
| `replay-rx.log` | regression | `npm run test:eval -- --suite rx --replay` | exit 0; PASS Rx 23 cases |
| `npm-test.log` | regression | `npm test` | exit 0; 726 tests, 726 pass |

## AC to test map (all tests NEW; RED in `red-behavior.log`, GREEN in `green.log`)

| AC | Unit (`test/eval-diagnostics-unit.test.js`) | Integration (`test/eval-diagnostics-integration.test.js`) | E2E (`test/eval-diagnostics-e2e.test.js`) |
| --- | --- | --- | --- |
| AC1 versioned bounded trace, actual outcome, safe code, monotonic duration | `collector records versioned trace with actual outcome, safe code and monotonic injected duration`; `missing end, missing start, duplicate ids, cancellation and non-finite clocks stay safe`; `bounds apply while accumulating tools, keys, names and reply` | `replay through the real worker returns a bounded redacted trace of actual tool outcomes`; `partial worker failure keeps safe diagnostics for steps that ran; cases never share traces` | `synthetic CLI run reports bounded redacted diagnostics for failing cases` |
| AC2 redaction before persistence/console; only expected values | `redaction removes contacts, secrets, nested sensitive keys and env secrets before persistence`; `safe serializer handles cycles, depth, width, non-JSON types and throwing getters`; `console summary is bounded and redacted` | `failing and refused replay steps record expected/actual and refusal without leaking values`; `default captures are separate run directories, sanitized, replay-compatible and never clobbered` | `synthetic CLI run reports ...` (report file + stdout/stderr scanned for phone/email/API-key/env secret); `--record captures are separate, sanitized, replayable and never silently clobbered` |
| AC3 failed fields expected/actual, absent vs null/false/0/'' | `scorer details and failed-field diagnostics distinguish absent, null, false, zero and empty` | `failing and refused replay steps record expected/actual ...` (stored `null` vs expected `0`, absent field) | `synthetic CLI run reports ...` (`patients[0].species` expected/actual, `visits[0].patientId` absent) |
| AC4 separate captures, explicit overwrite, canonical/symlink/traversal, atomic, no-clobber incl. parallel | `capture identifiers reject traversal, absolute, separators and oversize values` | `default captures are separate run directories ...` (duplicate + 8 parallel writers); `reference directories require explicit overwrite, including aliases and nested paths`; `interrupted overwrite and no-clobber writes leave existing bytes intact and clean temp files`; `symlinked capture directories, ancestors and target files are refused` | `--record captures are separate ...`; `reference, symlink and invalid record options are refused before any case runs`; `parallel default --record runs write distinct capture directories under eval/captures` |
| AC5 three levels + replay compatibility | all 8 unit tests | all 7 integration tests | all 4 E2E tests; replay of a capture through `--replay --recordings`; clinical 36 and Rx 23 replay logs above |

## Test corrections made during GREEN (honest record)

- Integration `failing and refused replay steps ...`: the RED version expected `weightKg` absent; the real store persists `weightKg: null`. The assertion now checks expected `0` vs actual present `null` (a stronger null-vs-zero check) and adds a never-stored `nickname` for the absent case.
- E2E `--record captures ...`: the RED version expected the synthetic `intake-new-rabbit` capture to replay as `completed`. That capture faithfully contains an invalid-cents `upsert_visit`, which the existing fail-closed replay schema rejects, so the assertion now expects `execution_failed` / `invalid_recording_params` with the earlier steps traced; `intake-walkin-basic` replays `completed`, and the integration test replays a fully valid sanitized capture as `completed`.
- Unit test 2 expectation for a superseded duplicate call id (`incomplete`/`incomplete`) was kept; the implementation closes the superseded entry immediately.

## Review follow-up (Codex review of integrated aa1fff0)

RED commit `d22f3e4` adds `test/eval-diagnostics-review.test.js` (4 unit, 4 integration, 1 E2E) before any production change. `review-red.log`: 9 tests, 0 pass, 9 fail for the reported reasons. `review-probes-red.log`: Codex's `/tmp/vetscribe-review-probes.mjs` reproduces all three blocking bugs on the pre-fix tree (`true`, `true`, `written ... true`). After the fix: `review-green.log` 9/9; `review-probes-green.log` `false`, `false`, `directory_changed ... false`; `green-after-review.log` original 19/19; `regression-eval-after-review.log` 17/17; `replay-clinical-after-review.log` PASS 36; `replay-rx-after-review.log` PASS Rx 23; `npm-test-after-review.log` 735/735.

| Finding | Regression test(s) | RED | GREEN |
| --- | --- | --- | --- |
| 1 top-level-only allowlist leaks nested values | unit `expected-field allowlist is recursive through objects and arrays`; unit `failed-field actual values never persist nested data the golden did not expect` | nested `UNEXPECTED-*` persisted | recursive masks + shape-only actuals |
| 2 secret sliced before redaction | unit `known secrets are redacted across truncation boundaries with bounded work` | `word0 word1` prefix persisted | `redactWindow` range redaction |
| 3 directory swap writes reference | integration `a capture directory swapped for a reference symlink BEFORE write is refused`; integration `swaps DURING write (after temp create, before publish) never reach the reference` (open/link/rename/lstat hooks, both modes) | reference written / `exists` misclassification | pinned identity, fail-closed checks, temp-path publish |
| Unbounded accumulation (open ids, raw name, value tree, case budget) | unit `callback accumulation is bounded (open ids, names, value trees, per-case budget)` | no bounds / no stats | bounded collector, `maxValueBytes` |
| Audit-start failure reported as completed | integration `real tools whose audit start fails are traced as errors, not completed or refused` (real `lib/tools.js`, store, workflow, gate) | `completed` / `not_proposed` | `audit_unavailable` |
| Synthetic isolation, armed traps | integration `the synthetic network guard blocks and records every network primitive` | module missing | 7/7 primitives blocked, sentinel |
| Isolation + partial reply on failure via normal CLI | E2E `synthetic CLI workers are isolated from real HOME, credentials and network; partial replies survive failures` | no `harness`, no partial reply | harness all zero, redacted partial reply |

Test changes after RED (honest record): the audit-outage integration test first installed the outage above the instrumentation (so it could not observe it); it now installs it beneath, at the real tool boundary. The E2E harness object gained `checkoutContextReads`, and a second run against the real HOME was added after the guard found pi's ancestor `AGENTS.md`/`CLAUDE.md` discovery and git worktree metadata reads (24 in this checkout); those are reported separately, any other real-home read still fails. The guard is armed by worker argv instead of `VET_EVAL_*` environment variables, so `.env.example` (shared) needs no change and an operator's environment cannot arm or disarm it.

## Review extension: session instruction isolation and final reply

RED commit `f21729e` adds `test/eval-session-isolation.test.js` (unit, integration and E2E) and changes the review E2E expectation from "ancestor context reads are visible (>0)" to "zero unintended context reads". `session-red.log` (at f21729e) shows the review E2E with 24 `checkoutContextReads`, the unit test failing because `trustedInstructions` didn't exist, the integration test getting `agentsFiles` = agent-home/AGENTS.md, **repository AGENTS.md (developer instructions)**, brain.md, and the E2E reply concatenating intermediate text (`INTERMEDIATE-TEXT ... SECOND-INTERMEDIATEFinal answer only.`). Two test corrections were made after that RED: the provider-side prompt extraction now also reads system-message `sections`, where pi carries the context files (the first version read only `content`), and the E2E now uses the 2-turn `treatment-multiple-turns` case so it actually exercises prior-turn leakage. `session-red-final.log` re-runs the final tests against the pre-fix production files (worker.js and agentSession.js restored from f21729e): 3/3 fail for the expected reasons. GREEN: `session-green.log` 3/3; `review-green-after-session.log` 9/9; `green-after-session.log` 19/19; `review-probes-after-session.log` false/false/directory_changed; `replay-clinical-after-session.log` PASS 36; `replay-rx-after-session.log` PASS Rx 23; `npm-test-after-session.log` 738/738.

| Requirement | Test | Fix |
| --- | --- | --- |
| Clinical session context = exactly agent-home AGENTS.md + brain.md, no ancestor reads | unit `trusted clinical instructions are exactly agent-home AGENTS.md and brain.md, read without ancestor probes`; integration `the installed pi session and provider see only trusted instructions and the exact chat tools` (installed DefaultResourceLoader/createAgentSession via lib/agentSession.js, faux provider, guard armed) | `lib/agentSession.js`: `noContextFiles: true` + `trustedInstructions()` override |
| Zero unintended context reads in synthetic CLI runs | review E2E (updated) and session E2E harness assertions | same |
| Reply = final assistant message; partial text of a failed final message only | E2E `synthetic CLI reply is only the final assistant message; failed turns keep only their own partial text` | `lib/eval/worker.js` message_start/message_end boundaries |

Capture safety remains fail-closed checking (no descriptor-relative I/O in Node); see the earlier limits. It does not guarantee anything against an attacker who can swap directories arbitrarily often and race every check, beyond: no reference file is created or modified through the temp-path publish.
