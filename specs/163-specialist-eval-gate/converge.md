# Converge: #163

Branch `jbaker7989/next-priority-163`, base `afb9b0f`. Node 24.20.0. Synthetic data only; no paid provider call.

## Acceptance criteria

| AC | Result | Evidence |
| --- | --- | --- |
| AC1 enable only with a passing live report for the pinned model and current behaviour | Met | Admin switch refused with 409 `evaluation_required` and audited, after the store's own authorization (403 first); the worker, manual re-run, hand-offs and provider pool admit nothing without current evidence; drift (model, behaviour, catalog, scorer) removes eligibility. Unit, integration and e2e tests below. |
| AC2 at least 20 triage cases, 100% red-flag recall, under-triage limit | Met | 27 cases: 13 red-flag (recall 1, all decided by code with no model call), 13 model-decided (under-triage 0, limit 0.1), 1 expected skip; no-diagnosis 1. |
| AC3 replay in CI on every PR; live run from the CLI | Met | `.github/workflows/ci.yml` eval job step "Deterministic triage replay"; `npm run test:eval -- --suite triage` (live), `--synthetic`, `--clinic-catalog`; `npm run eval:record -- --suite triage`. |

## New tests (constitution III)

- Unit: `test/specialist-eval-163-unit.test.js` (8 tests).
- Integration: `test/specialist-eval-163-integration.test.js` (5 tests, real SQLite store).
- End-to-end: `test/specialist-eval-163-e2e.test.js` (3 tests: real `scripts/eval.js` and `scripts/eval-record.js` processes, OIDC admin and staff over HTTP, the job worker).

## Red evidence

- `evidence/red.log`: 11 new tests against unchanged production (commit 9275224). Assertion failures: switch on 200 (expected 409), the model called without evidence, the provider pool serving an unevaluated model, `evalSuite` still `none`, and an unknown `triage` CLI suite. The other failures are missing modules.
- `evidence/red-review.log` (against 6b0a71d): scorer change not making evidence stale; counts dropped.
- `evidence/red-review-authz.log` (pre-fix store): an admin on without evidence accepted by the store.
- `evidence/red-review-cli.log` (against 0261bf3): evaluation key not installed, a `VET_AGENT_MODELS`-only pin rejected, and a disk-catalog report accepted for a clinic running another catalog.

## Green evidence (head 6bd36b7 unless stated)

- `node --test test/specialist-eval-163-*.test.js`: 16 pass, 0 fail.
- `npm test` (`evidence/npm-test-final.log`): 2436 tests, 2306 pass, 0 fail, 130 skipped (PostgreSQL and platform skips). The earlier run on 0261bf3 (`evidence/npm-test-0261bf3.log`) had 1 failure in the untouched HA-04 chat-lease test. It passed 3 of 3 times rerun alone and passes in the final run, so it is a load flake.
- Replays: clinical 36 cases PASS, Rx 24 cases PASS, triage 27 cases PASS (`evidence/replay-*.log`).
- Clinical and Rx behaviour digests are unchanged from the base (`evidence/digests.log`), so no new clinical or Rx live evidence is needed.
- `actionlint .github/workflows/ci.yml` clean; `git diff --check` clean apart from trailing whitespace in a captured log.
- Storage guard: see `evidence/storage-guard.log`.

## Remaining

- #167 registers the billing, summary and reminder suites. Until then those agents cannot be enabled, and test fixtures use placeholder suites through the gate's `suites` constructor argument.
- Real clinic evidence needs an authorized live run by an operator. No automated test produces it.
- The Rx `eval:record` and `--record-report` paths still check against the disk catalog (unchanged, outside #163).
