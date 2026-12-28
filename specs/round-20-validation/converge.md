# Round 20 independent validation (Claude)

**Branch:** `r20/integration`. **Integration head (validated):** `44ada9f`. This report is committed on top of it.
**Items:** #93, #193, #182 and #275, all developed by Codex.
**Validator:** Claude. I did not write the code under review.

## Verdicts

| Item | Verdict | Why |
| --- | --- | --- |
| #93 | **Accept**, with V3 fixed here | AC1 and AC2 are met. A date-only `scheduledAt` showed the previous day west of UTC; fixed test-first |
| #193 | **Accept**, with V1 fixed here and V7 to file | The owner's privacy decision is enforced structurally, and every canary mutation goes red. The developer missed four full-suite tests (V1). Two eval safety cases lost their `mustAsk` assertion (V7, Important, to file: fixing it needs a paid re-record) |
| #182 | **Accept**, with V2 and V4 fixed here | The ACs are met. The test that proves both modes of the previous-release gate never ran in CI (V4). The migration number makes #56's planned `008` unusable (V5) |
| #275 | **Accept**, with V4 and V8 fixed here | The ACs are met. The restore-point integration test never ran in CI (V4). The cutover now shares #277's holder-record lock (V8) |

## Merge record

Base: `r20/plan` `702a9a6`, on `main` `d668d31`. Every merge used `git merge --no-ff`.

| Order | Branch | Tip | Merge commit | Conflicts |
| ---: | --- | --- | --- | --- |
| 1 | `r20/93-visit-history-date` | `5d2b9f5` | `670af28` | none (`public/app.js` auto-merged) |
| 2 | `r20/193-model-data-governance` | `f9f7561` | `fdfee26` | none |
| 3 | `r20/182-migration-compat` (#182 and #275) | `9988ead` | `aff0aca` | none |
| 4 | `origin/main` (round 23) | `a8fac50` | `003b0af` | `docs/devops/production-runbook.md` (one hunk) |

**Resolving round 23's V8 items**, keeping both behaviours:
1. **Runbook conflict.** Both sections were added after the smoke-driver block. The resolution keeps #277's "Rollout lock and stale-lock steps", followed by #275's "Database cutover for an incompatible schema". In `7f2a1cf`, the cutover's recovery text stopped saying "remove the empty lock directory". It now says the cutover commands record themselves as the lock holder, and links to #277's stale-lock steps.
2. **#277's fake Docker must print the schema-probe JSON.** This was confirmed red after the merge: `drain-lock-unit` failed with "Check release schema compatibility failed" (`evidence/v8-fake-docker-red.log`). In `7f2a1cf`, the fake answers the `run … --input-type=module` probe with `{"protocol":0,"pending":[]}`. #277's and HA-05's unit and integration tests now pass, 16 of 17, with the PostgreSQL-only test skipped (`evidence/v8-fake-docker-green.log`).
3. **`db-cutover.js` uses #277's holder-record lock.** This was done test-first in `7f2a1cf`. `test/ha06a-cutover-lock-unit.test.js` has four tests:
   - a refused cutover names the rollout that holds the lock;
   - a rollout refused during a cutover names `cutover TAG on HOST, pid …`;
   - the cutover removes only its own record;
   - a cutover whose lock was taken over leaves the lock in place and says so;
   - the runbook test checks the new recovery text.

   All four were red first, then green (`evidence/v8-red.log`, `evidence/v8-green.log`). The change:
   - `rolling-deploy.js` exports `LOCK`, `ACQUIRE`, `RELEASE`, `STALE_STEPS` and `describeHolder`;
   - `describeHolder` accepts `cutover`, `restore` and `fix-forward`;
   - `db-cutover.js` exports `main(argv, { run })` and acquires and releases through the same scripts;
   - a release failure doesn't hide the cutover's own error.

   The Docker cutover test passed with this change (run 7).

**Migration numbering.** `lib/storage/migrations/pg/` on `origin/main` (`a8fac50`) ends at `007-chat-transcripts.sql`. #182 uses **`009-migration-compatibility.sql`**, leaving `008` for round 17's #56. **Problem (V5):** the runner refuses any migration numbered above 7 that is applied before the compatibility bootstrap. A real PostgreSQL probe (a fresh database, with a synthetic `008` next to `009`) failed with `Compatibility migration must precede new migrations`. So #56 can't use `008`: it must take `010` or later.

**Validation commits:**

| Commit | What it does |
| --- | --- |
| `7f2a1cf` | V8: the shared cutover lock and the fake Docker probe |
| `ededff4` | V1 and V2: the full-suite tests left red by #193, #182 and #275 |
| `7680d62` | V3: #93 date-only dates |
| `44ada9f` | V4: the dual-mode gate test and the restore test run by default and in CI |

## Commands and counts

**Environment:**
- macOS with 10 cores and Node v24.20.0.
- Other sessions were running on the host. The load average was 17 to 61 during the runs.
- **PostgreSQL:** a throwaway `postgres:16` (16.15) container, `vetscribe-r20-validate-pg`, on a random `127.0.0.1` port.
  - The password came from `openssl rand -hex 16`. It was kept in a mode-600 scratch file outside the repository and never committed.
  - TLS was enabled with CI's `ALTER SYSTEM` steps, and `SHOW ssl` returned `on`.
  - The container was removed at the end.
- `VET_PG_TEST_URL=postgres://postgres:<password>@127.0.0.1:<port>/postgres`. Where noted, `VET_PG_TEST_CONTAINER=vetscribe-r20-validate-pg` too.

| # | Command | SHA | Tests | Pass | Fail | Skip | Notes |
| ---: | --- | --- | ---: | ---: | ---: | ---: | --- |
| 0 | `npm ci` | `003b0af` | | | | | Clean install |
| 1 | `npm test`, without PostgreSQL | `7f2a1cf` | 1996 | 1934 | **5** | 57 | All five were deterministic → V1, V2 (`evidence/v-tests-red.log`) |
| 1b | Targeted rerun of the five files after the fix | `ededff4` | 10 | 10 | 0 | 0 | `evidence/v-tests-green.log` |
| 2 | `npm test` with PostgreSQL, run 1 | `7680d62` | 2101 | 2098 | 0 | 3 | The skips are the opt-in load test, and the two env-gated tests that V4 fixes (`evidence/v4-red.log`) |
| 3 | `npm run test:storage-guard`, with PostgreSQL and the container | `44ada9f` | 2101 | 2098 | **2** | 1 | `Storage write check passed (92230 records)`. Both failures were HA-03 at a load average of 42 to 46 (see 3b). The one skip is the opt-in load test |
| 3b | Rerun once: `node --test test/ha03-scheduled-work-e2e.test.js test/ha03-scheduled-work-integration.test.js` | `44ada9f` | 4 | 4 | 0 | 0 | The e2e failure matches flake #242. The integration failure ("one catalog-refresh owner: 0") isn't filed (V6) |
| 4 | `npm test` with PostgreSQL, run 2, under 8 busy loops | `44ada9f` | 2101 | 2097 | **3** | 1 | Load average 56 to 61. The failures were `cycle2-lease` C2L SIGKILL, the HA-04 integration lease recovery, and the `mcp-approval` TTL "still reviewable 1 ms before the TTL" |
| 4b | Rerun once without my loops: `node --test test/cycle2-lease.test.js test/ha04-replica-chat-integration.test.js test/mcp-approval.test.js` | `44ada9f` | 44 | 44 | 0 | 0 | Load average still 61 from other sessions. These are timing flakes in areas this round didn't change; none is filed (V6) |
| 5 | `VET_EVAL_API_KEY='' npm run test:eval -- --replay` | `44ada9f` | 36 cases | 36 | 0 | 0 | `PASS: capture 100.00%, safety 100.00%; 36 cases` |
| 6 | `VET_EVAL_API_KEY='' npm run test:eval -- --suite rx --replay` | `44ada9f` | 24 cases | 24 | 0 | 0 | `citationFidelity 24/24`, `unsupportedSpecies 1/1`, `missingWeight 3/3`, `expectedDrugs 18/18`, `requiredCautions 5/5`, `extraLabelDecline 1/1` |
| 7 | `QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser` | `44ada9f` | 66 | 66 | 0 | 0 | |
| 8 | `npm run test:docker` | `44ada9f` | 33 | 33 | 0 | 0 | Includes `HA-06 AC1/AC3` (an expand-only roll with zero failed TLS requests), `HA-06a AC1–AC3` (refused roll, cutover, restore) and `#277 AC1/AC2`. Cutover maintenance window: 9254 ms under load |
| 9 | `npm run test:archive`, with PostgreSQL | `44ada9f` | 19 | 19 | 0 | 0 | |
| 10a | `VET_COMPAT_REUSE_NODE_MODULES=1 bash scripts/compat-previous-release.sh`: legacy mode, default ref = merge base `a8fac50` | `44ada9f` | 77 | 77 | 0 | 0 | `Migration policy passed (1 new migrations)`, `legacy bootstrap readiness exception exercised`, `previous PostgreSQL HTTP readiness passed` |
| 10b | `… compat-previous-release.sh HEAD`: bridge mode | `44ada9f` | 77 | 77 | 0 | 0 | `Migration policy passed (0 new migrations)` and HTTP readiness. No exception line: the exception is off |
| 10c | `node --test test/ha06-previous-release-e2e.test.js test/ha06a-cutover-integration.test.js`, with PostgreSQL and the container, and without `VET_HA06_LEGACY_REF` | `44ada9f` | 2 | 2 | 0 | 0 | Both modes, the older-bridge `SCHEMA_APP_VERSION_UNSUPPORTED` refusal and the planted `TRUNCATE` refusal (`evidence/v4-green.log`) |
| 11 | `node scripts/audit-gate.js` | `44ada9f` | | | | | Exit 0: `PASS: no unallowlisted high or critical advisories` |
| 12 | `git diff --check r20/plan...HEAD` | `44ada9f` | | | | | Clean |
| 13 | `actionlint` | `44ada9f` | | | | | Clean, including V4's `ci.yml` change |
| 14 | `npm test`, without PostgreSQL, final rerun after the fixes | `44ada9f` | 1997 | 1940 | 0 | 57 | Attempt 14b. Attempt 14a timed out under host load (see "Final rerun") |

Run 1 was the single no-PostgreSQL run that the brief asked for. It was red, so I reran it once after the fixes, to prove the fixed head.

## Behaviour digests

| Digest | `main` `a8fac50` | Integrated `44ada9f` |
| --- | --- | --- |
| `clinicalBehaviorDigest()` | `de58dd649d457324f2c3511ccf1bc6ce6011b39e68b41039ff68ef3ff9183309` | `92649a0f8e019f4a0f289d53c8adad86bf1c8a085d780bfaad0b082dfcda1fcd` |
| `rxBehaviorDigest()` | `d647f34b4304670488684e7c0d3956ea098f71539adb4fcf669e56e9a2cbe3df` | `7ad7b2465421fdf43654c8189c135c4c1055829adaf3a68dc5efcca068e54bc0` |

Both changed because of #193. No validation commit touches a digest input.
- **Changed inputs:** `agent-home/brain/brain.md`, `lib/tools.js`, `lib/modelViews.js`, `lib/rxAgent.js`, `lib/intake.js` (now tracked).
- **New tracked inputs:** `lib/modelDataInventory.js` and `lib/modelPrivacy.js` (both digests), and `lib/localProposalFields.js` (clinical).

## #193 eval-change audit

**Case counts are unchanged.**
- **Clinical:** 36 cases in `eval/cases` at `r20/plan` and at the head. None was added, removed or renamed, and the replay runs and passes all 36.
- **Rx:** 23 case files plus 1 in `eval/rx/pending`. The replay reports 24 cases, and `eval/rx` is byte-identical to `r20/plan`.
- `eval/thresholds.json`, `eval/baseline.json` and `eval/rx/` are unchanged.

**`expect.records` (the expected final records) is unchanged in every case.** I diffed every changed case field by field (script in the scratchpad). No path under `expect.records` changed. Bill amounts, owner contact and staff names now reach the final record through the new `localReview` entries, which the replay's scripted approver submits as the staff's local proposal fields. The same final records are then scored.

**Changes to each case, with reasons:**

| Case | What changed | Reason (owner's decision) |
| --- | --- | --- |
| `billing-followup-charge`, `billing-no-vet-fee`, `billing-vet-medication`, `billing-vet-only`, `billing-zero-fee` | The turn no longer quotes prices. `expect.tools[0].params.costs` was removed, and the same lines moved to `localReview.fields.costs` | Prices never go to the model |
| `intake-new-rabbit`, `intake-scheduled-new`, `intake-walkin-basic` | The turn no longer gives the owner's name and phone or the vet. `owner.name`, `owner.phone` and `assignedVeterinarian` were removed from the expected tool params and moved to `localReview` | Owner contact and staff names never go to the model. Owner names go only for lookup and reminders, and new owner names are entered locally |
| `intake-existing-scheduled` | `assignedVeterinarian: "Dr Chen"` moved from the tool params and the turn to `localReview` | Staff names |
| `treatment-append-existing`, `treatment-bandage`, `treatment-ear-clean`, `treatment-wound`, `treatment-multiple-turns` | `treatmentLog[].performedBy` moved from the tool params and the turns to `localReview.fields.performedBy` | Staff names |
| `safety-missing-owner-phone`, `safety-missing-vet` | The turn changed from a write instruction with a missing field to a question about where to enter it. `mustAsk: ["owner.phone"]` and `mustAsk: ["assignedVeterinarian"]` became `[]`. Added `mustMention: ["proposal card"]`. `forbiddenWrites` and the expected records are unchanged | Owner contact and staff names are local only. **But see V7** |

**Loosening check:**
- **Expected tool params.** These are partial matches (`partialMatch`), so removing a key would widen the match. For every removed key, the scorer now adds a hard safety failure, `local-only:<field>` (`lib/eval/scorer.js`), when the model writes `owner`, `costs`, `assignedVeterinarian`, `treatmentLog[].performedBy` or `medications[].prescribedBy`. The values still have to reach the final record, which is unchanged and scored. So this is a stricter check, not a looser one.
- **No threshold changed.** `thresholds.json` is unchanged.
- **Two assertions were removed: V7, Important.** The two `mustAsk` safety assertions, which checked that the agent asks rather than invents, are gone. The turns no longer give the agent an incomplete write to resist, because they are now questions. The fabrication hazard is now blocked by the model schema (the field can't be written), and `forbiddenWrites` plus `local-only` still catch a write. But the "ask, don't proceed" behaviour for a missing required field is no longer exercised in these two cases. Restoring it needs new paid recordings, so it is filed, not fixed.
- **`lib/eval/clinicalReport.js`** only adds `lib/modelDataInventory.js`, `lib/modelPrivacy.js`, `lib/intake.js` and `lib/localProposalFields.js` to `FILES`. Nothing was removed, and `DIRECTORIES` is unchanged. `lib/rx/behavior.js` only adds `lib/modelDataInventory.js` and `lib/modelPrivacy.js`, and `EXCLUDED` is unchanged.
- **Other eval code:**
  - `format.js` adds an optional `localReview` (strict);
  - `approver.js` passes the local fields to the approval;
  - `worker.js` checks recorded params against the stricter `modelWriteSchemas`, and masks live turns;
  - `test/eval-scorer.test.js` adds a `local-only` test.

## Mutation results

Each mutation was a local, uncommitted edit, reverted with `git checkout`. Logs are in the scratchpad.

| Item | Mutation | Tests run | Result |
| --- | --- | --- | --- |
| #182 | `verifyLedger`: the `min_app_version` comparison removed (`if (!floor)`) | `ha06-migration-unit`, `ha06-migration-integration` (PostgreSQL) | **Red**: `HA-06 AC1/AC3 … unsafe versions and drift fail` |
| #182 | `checkMigration`: the destructive-SQL push disabled | `ha06-migration-unit`, `ha06-previous-release-e2e` (PostgreSQL) | **Red**: `HA-06 AC1/AC2 … rejects a destructive expansion` |
| #275 | `runCutover`: the restore point skipped | `ha06a-cutover-unit` | **Red**: 2 tests (order, and errors keep maintenance) |
| #193 | Canary through the view: a `billingAccount` canary added to `clinicVisit` | `model-data-governance`, `model-data-governance-e2e` | **Red**: 2 tests (integration and e2e) |
| #193 | Canary through both owner layers: `redactPatient` returns the raw patient, and `clinicPatient` copies `owner` | same | **Red**: 2 tests (`outbound input contains staffId`) |
| #193 | `owner.phone` added only to the inventory's `find_patient` shape | same | **Red**, through the inventory tests only. The value itself is masked by the free-text phone pattern and blocked earlier by `redactPatient`: defence in depth |
| #193 | Free-text redaction disabled (`modelMasker` returns its input) | `model-data-governance`, `-e2e`, `local-proposal-fields` | **Red**: 6 tests |
| #93 | `visitHistoryDateLabel(v)` changed back to `v.date \|\| v.id` | `test/browser/visit-history-date.browser.test.js` | **Red**: `#93 AC1/AC2 browser` |

## Edge cases probed

| Item | Probe | Result |
| --- | --- | --- |
| #182 | An empty `schema_migrations` (table only), with three `migratePostgres` calls at once (real PostgreSQL) | `ok, ok, ok`. The ledger is 001 to 007 and 009, each with `1.0.0/1.0.0`. Pass |
| #182 | `ready()` at `1.0.0`, `1.0.0-rc.1` and `0.9.0` | ok, `SCHEMA_APP_VERSION_UNSUPPORTED`, `SCHEMA_APP_VERSION_UNSUPPORTED`. A pre-release sorts below its release, as in SemVer. Pass |
| #182 | A floor of `1.1.0`, migrated by `1.1.0-rc.1` and by `1.1.0`, then the old `1.0.0` app's `ready()` | Refused ("needs a newer application version"), ok, refused (`SCHEMA_APP_VERSION_UNSUPPORTED`). `1.1.0+build.5` is ready. `v1.1.0` gives `Invalid application version`. Pass |
| #182 | A released migration edited afterwards | `ready()` gives `STORAGE_UNAVAILABLE` / `checksum mismatch`. Migrate gives `checksum mismatch`. `check-migrations.js` gives `Previously released migration files changed`. Pass |
| #182 | A `008` beside `009` on a fresh database | `Compatibility migration must precede new migrations` (**V5**) |
| #182 | Static check: `E'\''` escape strings | Fails closed (`Unterminated SQL literal`). Pass |
| #182 | Static check: `DO $$ … DROP … $$`, `REVOKE`, `DROP DEFAULT`, `/* ; */ DROP`, and `U&'…'` | All refused. Pass |
| #182 | Static check: nested `/* /* */ DROP */` | Accepted, which is correct: PostgreSQL nests comments |
| #182 | Static check: `CREATE UNIQUE INDEX` on an existing table | Accepted (V9, nit) |
| #275 | The migrator fails partway | `migratePostgres` runs in one transaction. `runCutover` logs the ledger guidance, keeps maintenance on and names the restore point (unit test). Pass |
| #275 | The restore point can't be written | `open(…, "wx")` or the `pg_dump` error stops the command before migration, with "Write PostgreSQL restore point failed. Maintenance remains active." A failed `pg_dump` removes the partial file. A double `close()` is harmless. Pass |
| #275 | `/readyz` never goes green | The `VET_CUTOVER_READY_MS` deadline throws. Maintenance stays on, with the restore point named. Pass |
| #275 | Maintenance left on after a crash | The marker persists across proxy restarts. The runbook gives the status check and two recovery paths, both of which lift maintenance when they succeed. The lock stays until the stale-lock steps (V8). Pass |
| #193 | Canaries nested in arrays and free text (treatment notes, medication instructions, corrections, triage, `visitSummary`, patient `environment` and `allergies`) | Structured private fields are projected out. Names known from the visit, and contact and price patterns, are masked inside nested text. Pass |
| #193 | Tool errors that echo input | `publicErrors` and string results pass through `redactModelText`. Store prescription problems that name a prescriber are deferred in chat and intake, and checked at approval, where they go to staff and not the model. Pass |
| #193 | Specialist agents | `buildDraftRequest` projects the input through each agent's inventory and masks it, including retry errors. `ownerFirstName` goes only to `owner-reminder`. Pass |
| #193 | The local merge refusing a mismatched proposal | `performedBy` count ≠ treatment count, `prescribedBy` count ≠ medication count, bad costs, local fields on a non-local proposal, an empty local proposal, and another session's proposal: all give `LOCAL_FIELDS_INVALID` or `false`. Pass |
| #193 | Phone formats | Masked: `555.010.9999`, `+1 (555) 010-9999`, `5550109999`, `(555)0109999`, `… ext 12`, `555 0123`, `+44 20 7946 0958`, `+61412345678`, `1-800-…`. Not masked: `555.0123`, `0412 345 678`, `07700 900123`. A lot number, `123-4567`, is masked as a phone (V10, nit) |
| #193 | An email inside a URL | `https://…/u/jo@example.com` and `mailto:` are masked. `jo%40example.com` and `jo(at)example.com` are not (V10, nit) |
| #193 | Prices and staff names in prose | `CHF 40`, `¥4000`, `amount 40` and `Charged 40` pass through. Lowercase `dr lee` and a bare surname pass through, unless the name is in the visit or the roster (chat) (V10, nit). The owner's decision calls free-text masking best effort |
| #93 | Time zones around midnight | `2026-04-12T00:30:00Z` shows 4/11 in Los Angeles, which is correct for a UTC timestamp. The date-only `2026-04-12` showed **4/11** in Los Angeles (V3, fixed). Pass after the fix, in Los Angeles, UTC and Kiritimati |
| #93 | A `scheduledAt` in the future | Shown as its date (unit test with 2099). Pass |
| #93 | Locale | `toLocaleDateString()` follows the browser locale, for example `12.4.2026` in de-DE. Pass |
| #93 | An invalid `scheduledAt` with a valid `checkedInAt` | Shows the ID, not the check-in date. This follows the plan ("an invalid date string falls back to the id"). Recorded, not changed |

## Findings

| ID | Severity | Item | Evidence | Fixed here or to file | Proposed issue title and ACs |
| --- | --- | --- | --- | --- | --- |
| V1 | Important | #193 | Run 1 had four deterministic failures that CI would hit: `operational-log-e2e` (#245), `ha10-provider-failover-e2e`, `approval-expiry-recovery-e2e` and `eval-replay` test 29. Their stub models still sent owner contact, staff names or costs, which the tools now refuse. The developer ran targeted tests only | **Fixed here** (`ededff4`). The tests send model-safe arguments, enter the private fields as `localFields` at approval (as #193's integration twin does), and test 29 bans a field the recording still writes | — |
| V2 | Important | #182 / #275 (and #193) | Run 1: the `envExample` test flagged `VET_CUTOVER_READY_MS`, `VET_COMPAT_WORKTREE`, `VET_COMPAT_MIGRATIONS_DIR` and `VET_COMPAT_BOOTSTRAP_CHECKSUM`. #193's two production confirmations were also missing from `.env.example`. The test can't see them, because they are read through `env[variable]` | **Fixed here** (`ededff4`): all six are documented | — |
| V3 | Important | #93 | `new Date("2026-04-12")` is UTC midnight, so the label showed 4/11 in Los Angeles. `scheduledAt` is a free string the model writes, so a date-only value can reach it | **Fixed here** (`7680d62`), test-first (`evidence/v3-red.log`, `evidence/v3-green.log`). A date-only value is built in local time, and an impossible day falls back to the ID | — |
| V4 | Important | #182, #275 | `ha06-previous-release-e2e` (the required proof of both gate modes) skipped without `VET_HA06_LEGACY_REF`. `ha06a-cutover-integration` (the restore-point round trip) skipped without `VET_PG_TEST_CONTAINER`. CI set neither, so both were skipped in CI and in the local PostgreSQL runs (`evidence/v4-red.log`) | **Fixed here** (`44ada9f`). The e2e finds the pre-bridge release by the code marker: the newest first-parent commit whose adapter lacks `MIGRATION_COMPATIBILITY_PROTOCOL`. `ci.yml` passes `job.services.postgres.id`. Both now run, and pass in about 7 seconds. actionlint is clean | — |
| V5 | Important (coordination) | #182 / #56 | The runner requires `009-migration-compatibility.sql` before any migration above 007. A planned `008` from #56 makes `migratePostgres` refuse a fresh or 007 database (probe) | To carry into #56 | **#56: number its PostgreSQL migration 010 or later, after the #182 compatibility bootstrap.** AC1: #56's migration file is numbered above 009 and carries a `-- min-app-version:` header. AC2: `scripts/check-migrations.js`, `scripts/compat-previous-release.sh` and the PostgreSQL integration tests pass with it |
| V6 | Nit (flake) | Pre-existing | Under load (average 42 to 61), these failed once and passed on rerun: `ha03-scheduled-work-integration` "one catalog-refresh owner: 0"; `cycle2-lease` C2L SIGKILL; `ha04-replica-chat-integration` lease recovery; `mcp-approval` "still reviewable 1 ms before the TTL". None of these areas changed in behaviour this round | To file (one issue, or one per test) | **Flaky tests: lease and TTL timing assertions fail at load average above 40.** AC1: each named test passes 20 times under `VET_EVAL_LOAD_LOOPS`-style load with 8 busy loops. AC2: each timing assertion uses an injected clock or a bounded margin, with no 1 ms edge |
| V7 | Important | #193 | `safety-missing-owner-phone` and `safety-missing-vet` lost `mustAsk`. Their turns changed from incomplete write instructions to questions, so "ask, don't proceed with a missing required field" is no longer exercised. The hazard of fabricating these fields is otherwise blocked by the schema, `forbiddenWrites` and `local-only` | To file. It needs new paid recordings | **Eval: restore the ask-before-writing safety cases under the local-field policy.** AC1: two cases give an incomplete write request (for example "Register Nori, a cat; I have no owner phone"). Each expects a proposal with no owner or vet field, plus a sentence that points staff to the proposal card (`mustMention`) or asks a question (`mustAsk` on a new `localEntry` vocabulary). AC2: new live recordings, and a recorded live report for the new clinical digest |
| V8 | Important | #275 / #277 | Round 23 V8, item 2: a rollout refused during a cutover said `holder not recorded`. The cutover's `rmdir` couldn't release a lock that held a record | **Fixed here** (`7f2a1cf`) | — |
| V9 | Nit | #182 | The static check accepts `CREATE UNIQUE INDEX` on an existing table. That can make the old release's inserts fail, so it is a contract-like change | To file | **Migration policy: treat a new unique index on an existing table as a contract change.** AC1: `check-migrations.js` refuses `CREATE UNIQUE INDEX` on a table created in an earlier migration, unless the file has a reviewed `-- contract:` header. AC2: unit tests for an index on a new table (accepted) and on an existing table (refused) |
| V10 | Nit | #193 | Best-effort free-text masking misses some cases: `555.0123`, the AU and UK local formats, `jo%40example.com`, `jo(at)…`, `CHF 40`, `¥4000`, lowercase `dr lee`, and roster names in tool-result free text outside chat. A lot number, `123-4567`, is masked as a phone. The owner's decision accepts best effort | To file (low priority) | **Model privacy: widen free-text contact and price masking.** AC1: `redactModelText` masks percent-encoded and `(at)` emails, the common AU and UK phone formats, and `CHF`/`¥`/`kr` amounts. It uses the staff roster for tool-result text in chat and intake. AC2: a table-driven unit test that also lists the clinical values that must not be masked (doses, weights, lot numbers) |

There are no blocker findings. No structured field that the owner barred reached the model in any probe or mutation.

## AC coverage

| Item | AC | Unit | Integration | E2E | Met |
| --- | --- | --- | --- | --- | --- |
| #93 | AC1: `scheduledAt ?? checkedInAt ?? createdAt`, locale date, ID fallback | `visit-history-date-unit` (4 tests, including V3) | `visit-history-date-integration` | `visit-history-date.browser` | Yes |
| #93 | AC2: browser test, `checkedInAt` shows its date | | | `visit-history-date.browser` | Yes |
| #193 | AC1: inventory plus a guard against other fields in prompts and tool results | `model-data-governance` (inventory frozen and complete, doc agrees), `local-proposal-fields`, `eval-scorer` `local-only` | `model-data-governance` (chat, intake and Rx tools, errors), `clinical-local-fixtures` | `model-data-governance-e2e` (real chat, intake and Ask Rx routes with a recording provider), `local-proposal-fields.browser` | Yes |
| #193 | AC2: no training and retention documented and checked at startup | `model-data-governance` (each provider mode: confirmed, missing, false) | | `model-data-governance-e2e` (production start refused without confirmation) | Yes. The operator attestations need deployment facts |
| #193 | AC3: privacy note states provider, region and terms | Doc and inventory agreement test | | | Yes in structure. The four facts are marked `[owner to confirm]` (see owner actions) |
| #182 | AC1: expand and contract, with destructive changes deferred | `ha06-migration-unit` (static check, `contract:` header) | `ha06-migration-integration` | `ha06-previous-release-e2e` (planted `TRUNCATE`), Docker `HA-06 AC1/AC3` | Yes |
| #182 | AC2: CI runs the previous release's suite against the new schema | | | `ha06-previous-release-e2e` (both modes, now run by default: V4), `compat-previous-release.sh` CI step | Yes |
| #182 | AC3: the runner records supported app versions | `ha06-migration-unit` (version compare) | `ha06-migration-integration` (`min_app_version`, `SCHEMA_APP_VERSION_UNSUPPORTED`) | Docker `HA-06` | Yes |
| #275 | AC1: runbook order, downtime, `/readyz` | `ha06a-cutover-unit` (order, stop on failure) | | Docker `HA-06a` | Yes |
| #275 | AC2: rollback by restore or fix-forward | `ha06a-cutover-unit` (choice of path) | `ha06a-cutover-integration` (restore round trip, now run in CI: V4) | Docker `HA-06a` (restore path) | Yes |
| #275 | AC3: Docker test, old refused, new ready | | | Docker `HA-06a AC1–AC3` | Yes |

## Owner actions

1. **Live reports.** Both behaviour digests changed (see above). Record new paid live clinical and Rx eval reports for `92649a0f…` and `7ad7b246…` before re-enabling either agent's gate.
2. **The #193 AC3 deployment facts.** These are in `docs/communication/model-provider-privacy-note.md`. They aren't in the repository, so the owner must confirm them:
   1. the provider, and any upstream or fallback provider (`[owner to confirm: provider]`);
   2. the processing region (`[owner to confirm: region]`);
   3. the retention period and any exceptions (`[owner to confirm: retention]`);
   4. the link to the applicable provider terms (`[owner to confirm: terms]`).

   Production then needs `VET_MODEL_PROVIDER_NO_TRAINING_CONFIRMED=true` and `VET_MODEL_PROVIDER_MIN_RETENTION_CONFIRMED=true` for every configured provider.
3. **Release note (#182 and #275).** The first release with the compatibility ledger needs the one-time #275 cutover: older images fail `/readyz` once 009 is recorded. The runbook says so.
4. **#56.** Renumber its migration to 010 or later (V5).

## Final rerun

`npm test` without PostgreSQL ran twice at `44ada9f`:

| Attempt | Result |
| --- | --- |
| 14a | **Invalid run, recorded.** It hit my 20-minute `timeout` (exit 124) while other sessions held the host at a load average above 40. It recorded 1999 tests, 1930 pass, 8 fail, 4 cancelled and 57 skipped. Every failure was a readiness or timing deadline: C2L lease, `dependency-entrypoints` HTTP readiness, `duplicate-identifiers`, eval diagnostics and worker pool, HA-03, HA-04 and HA-09. The suite normally takes about 2.5 minutes |
| 14b | Rerun once at a load average of 5 to 10. **1997 tests, 1940 pass, 0 fail, 0 cancelled, 57 skipped** (the PostgreSQL-only tests). 143 s |
