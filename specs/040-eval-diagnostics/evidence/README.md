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
