# Converge: #94 Displayed dose formula reproduces its own result

**Base:** r14/plan 4cf9e13. **Branch:** r14/94-dose-formula-arithmetic. **Production change:** `lib/rx/dose.js` only (formula display). **Node:** v24.20.0, Darwin arm64.

## AC-to-test results
| AC | Test (level) | Result |
| --- | --- | --- |
| AC1 / I1, AC1a | `#94 AC1 unit: 30 kg carprofen …`, `#94 AC1 unit: pounds gain decimals …` (unit) | pass; red on old code |
| AC1b | `#94 AC1b unit: per-kg doses show the recorded weight unrounded` (unit) | pass; red on old code |
| AC1c | `#94 AC1c unit: ranges show both ends …` (unit) | pass; red on old code |
| AC1 (phases) | `#94 AC1 unit: loading and maintenance phases …` (unit) | pass; red on old code |
| AC2 / I2, AC2a, AC2b | `#94 AC2 property: every label fixture …` and `#94 AC2 property: random per-lb and per-kg rates …` (unit, property) | pass; more than 4000 fixture phase formulas and 1500 random cases; red on old code |
| AC1 (pipeline) | `#94 AC1 integration: the Ask Rx pipeline …` (integration) | pass; red on old code |
| AC1 (user path) | `#94 AC1 end-to-end: … over HTTP …` (end-to-end) | pass; red on old code |

The decision (explicit conversion, adaptive pound precision) is recorded in `plan.md` and `clarify.md`. Every criterion is met, and none is unresolved.

## Verification (`evidence/green.log`, `evidence/red.log`)
- Red: `node --test test/rx-dose-formula.test.js test/rx-dose.test.js` against the old `dose.js`: 32 tests, 22 pass, 10 fail (the 9 new tests and the updated old formula assertion).
- Green, targeted: `node --test test/rx-dose-formula.test.js test/rx-dose.test.js test/ask-rx-ui.test.js test/ask-rx-route.test.js test/ma-agent-safety.test.js`: 89/89.
- Browser: `QA_CHROME=… node --test test/browser/ask-rx.browser.test.js`: 8/8.
- `npm test` without PostgreSQL: 1546 tests, 1511 pass, 0 fail, 35 skipped (PostgreSQL-only).
- `VET_PG_TEST_URL=<pg-url> npm test` (throwaway postgres:16, removed afterwards): 1625 tests, 1625 pass, 0 fail, 0 skipped.
- `VET_EVAL_API_KEY='' npm run test:eval -- --suite rx --replay`: PASS, 24 cases, before and after.
- `VET_EVAL_API_KEY='' npm run test:eval -- --replay`: PASS, capture 100%, safety 100%, 36 cases, before and after.
- `git diff --check`: clean.

## Rx behaviour digest (owner action)
`rxBehaviorDigest()` changes from `67b8f6cb1e906b4e195e2a21e2cb865c8b4c43dd1278406c4759182ba6b792b6` to `d93166c4a5f6819a538b8fa0e5408aa565d00ecf78cea789b0587e9bef81cadf`, because `lib/rx/dose.js` is hashed. The Rx suite digest is unchanged. The owner must record a new live Rx report before re-enabling Ask Rx in any clinic.

## Findings outside scope (not changed)
- **No weight bounds in `calculateDose`.** Any positive finite weight is accepted, so 1e-7 kg yields a calculated 0.0 mg dose. The old display printed `0.25–1 mg/lb × 0.0 lb = 0.0 mg` (red.log). A plausibility bound (for example, refuse below 0.01 kg) is a clinical policy decision for the owner.
- The browser fixture formula in `test/browser/ask-rx.browser.test.js` (`2–4 mg/kg × 10 kg = 20–40 mg`) is a static string. It still multiplies out and needs no change.
