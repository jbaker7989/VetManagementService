# Convergence: #100

Implemented the round-two section 4 contracts without application/server changes.
New files: .github/workflows/fda-catalog-refresh.yml, scripts/refresh-cycle.js,
lib/rx/refreshCycle.js, docs/devops/catalog-refresh.md, test/refresh-cycle.test.js,
test/refresh-workflow.test.js and the four files in this story directory.
Existing tests updated: test/catalog-manifest.test.js and test/envExample.test.js.
These are within the authorized tests scope; no other workers' implementation files changed.

## Acceptance and test mapping

| Criterion | Evidence | Result |
| --- | --- | --- |
| Eastern schedule/retries | January/July 1/8/9 and February helper units, timezone boundary, commented cron assertions, actionlint | Pass |
| Skip completed cycles | Main equal/newer version, exact open-PR branch units; real manifest integration; status CLI process with executable fake gh | Pass |
| Manual dry run | Boolean dispatch/gating assertions; 105-section fixture build/diff and stamp/publish CLI processes with gh/git executables that reject all calls | Pass locally; hosted run requires #101 |
| Publish/update PR | Injected Git/gh integration checks branch, allow-empty commit, scoped staging, diff body-file, create/edit; workflow uses App token for gh/git | Pass locally; live PR/CI requires #101 |
| Diagnostics | Build/status/install/test/publish logs, JSON diff, always-upload assertion, 400-day retention | Pass static validation; owner must permit retention |
| Day-8 failure | Eastern final-retry units, failure payload units, exact-title integration, two real CLI processes against stateful executable fake gh create one P1 issue then comment once | Pass locally; forced hosted run requires #101 |

The story adds **14 automated tests**: 4 unit, 4 integration, 4 end-to-end,
and 2 workflow contract checks. Two existing regression tests were corrected:
the catalog gate now validates source provenance and record invariants across
refreshes, rather than requiring the original 2026-12 migration forever; the
environment check exempts GitHub's runner-managed GITHUB_OUTPUT from local .env
configuration. A subprocess regression runs the real catalog test against a
refreshed manifest in an isolated temporary project, with accurate source dates.
No .env contents were read/printed and no agent-home/memory JSON was touched.

## Failing-first evidence

- Initial `node --test test/refresh-cycle.test.js test/refresh-workflow.test.js`:
  **9 tests, 0 passed / 9 failed**, because the helper module, CLI and workflow
  did not exist. Local log: /tmp/r2-100-red.log.
- First implementation run: **9 tests, 8 passed / 1 failed**; the test expected
  an input-name expression rather than the equivalent DRY_RUN environment gate.
  Corrected that assertion; subsequent focused run was **12/12 passed**.
- Added cycle-stamp integration before implementation: **1 test, 0 passed /
  1 failed**, Unknown refresh command: stamp-cycle. This prevents duplicate
  post-merge refreshes when the latest FDA source date is in the prior month.
  Stamp changes generated catalogVersion only; source asOf remains accurate.
- Added refreshed-catalog gate regression: **1 test, 0 passed / 1 failed**,
  actual catalogVersion 2027-07 versus pinned expected 2026-12. Local log:
  /tmp/r2-100-gate-red.log. The first probe inadvertently inherited Node's
  nested test-runner context; removing NODE_TEST_CONTEXT made it execute the
  intended child test and expose the failure before correcting the gate.
- First `npm test`: **528 tests, 527 passed / 1 failed**, detecting the new
  runner-only GITHUB_OUTPUT against the local environment-example assertion.
  Local log: /tmp/r2-100-test.log.
- Interim combined focused suite: **19/19 passed**. Added a fixture dry-run
  end-to-end test and final-newline cycle validation assertion; final focused
  coverage below includes both.

## Final validation (Node 24.20.0)

- `node --test test/refresh-cycle.test.js test/refresh-workflow.test.js
  test/catalog-manifest.test.js test/envExample.test.js`: **20/20 passed**,
  0 failed/skipped/cancelled, exit 0 (461 ms).
- `npm test`: **530/530 passed**, 1 suite, 0 failed/skipped/cancelled,
  exit 0 (55.97 seconds). Local log: /tmp/r2-100-test-final.log.
- `npm run test:eval -- --replay`: **36/36 cases passed**, capture 100%,
  safety 100%, exit 0. Report: eval/reports/2026-12-21T03-53-41-726Z.json.
- `npm run test:eval -- --suite rx --replay`: **23/23 cases passed**, citation
  fidelity 23/23, unsupported species 1/1, missing weight 3/3, expected drugs
  18/18, required cautions 5/5, exit 0. Report:
  eval/reports/rx-ec0a52d2-bacb-44ae-a2bf-cc9949c81d5e.json.
- Both replay suites also passed before the final test-only fixes: clinical
  **36/36**, Rx **23/23**, exit 0.
- `actionlint .github/workflows/fda-catalog-refresh.yml`: **pass**, exit 0,
  no diagnostics, actionlint 1.7.12 installed via authorized Homebrew command.
- `git diff --check`: pass. No browser suite needed (no UI changes).

## Owner/integration follow-up

Create/install the refresh App and configure REFRESH_APP_ID and
REFRESH_APP_PRIVATE_KEY (#101), permit its branch/PR/issue writes, ensure P1
label and 400-day artifact policy, then perform a hosted manual dry run, verify
App-authored PR triggers ci.yml, and force/repeat a day-8 failure. Tests here
never contact FDA or mutate GitHub. Missing App credentials fail clearly and
cannot report a GitHub failure issue without a valid App token; Actions remains
the diagnostic source in that case. A hosted timeout may prevent failure steps
from executing. No push, PR creation, issue mutation or additional workers.

Branch: jbaker7989/r2-100. One local co-authored commit; SHA is in the coordinator
completion message. Clarify/checklist/analyze steps are recorded in spec.md,
plan.md and tasks.md; all local completion gates are met.
