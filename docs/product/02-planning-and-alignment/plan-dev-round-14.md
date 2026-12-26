# VetScribe development plan for round 14

**Base:** `origin/main` at `04b5977971d4051df1b238eb9523604bb6c25d9f`
**Scope:** three bug stories, in priority order
**Estimate:** 7 points

These are the next three open bugs by priority. Round 13 is in progress in another session, and its issues (#188, #191, #211, #232 and #234) are excluded. Two other bugs are also excluded:
- #68 and #39 need paid live model evaluation, which only the owner can approve.
- #236 and #237 change the metrics collector that round 13's #188 is editing.

The batch runs in parallel:
- one Claude developer per bug, each in its own worktree;
- one Claude validator, which integrates the branches, runs every suite and reviews for bugs and edge cases;
- the coordinator, which handles GitHub delivery.

| Order | Issue | Priority | Points | Working area |
| ---: | --- | --- | ---: | --- |
| 1 | [#238](https://github.com/jbaker7989/VetManagementService/issues/238) Export reads stale SQLite data after the PostgreSQL cutover | P1 | 3 | Export command, storage selection, audit |
| 2 | [#89](https://github.com/jbaker7989/VetManagementService/issues/89) Find-by-name returns an arbitrary patient when several share the name | P2 | 2 | Store lookup, agent tool, intake planning, agent instructions |
| 3 | [#94](https://github.com/jbaker7989/VetManagementService/issues/94) Displayed dose formula doesn't reproduce its own result | P2 | 2 | Rx dose calculator and its display |

Neither #238 nor #94 had an estimate on GitHub; this plan sizes #238 at 3 points.

## Workflow and handoff

1. **Set up.** Start each bug in an isolated worktree based on the `r14/plan` branch, which is `04b5977` plus this plan. Read `AGENTS.md`, `.specify/memory/constitution.md`, the live issue and the section below.
   - Use synthetic fixtures and disposable databases only. Never read `agent-home/memory/*.json` or `.env`.
   - Model output comes from local replays or fakes. Make no paid model calls.
2. **Specify with Spec Kit.** Write `specs/<number>-<slug>/`:
   - `spec.md` holds the issue's acceptance criteria verbatim, with AC identifiers.
   - A clarification record covers anything ambiguous.
   - `plan.md` gives the design and interfaces.
   - `tasks.md` maps each AC to unit, integration and end-to-end tests.
   - `converge.md` records convergence and any unresolved criterion.
3. **Test first.**
   - Reproduce the reported failure with a test before changing production code, and record the intended failures in `specs/<…>/evidence/red.log`.
   - Make the smallest coherent change, rerun, refactor, and record sanitized green evidence (commands and pass counts) in `evidence/green.log`.
   - The constitution requires at least one unit, one integration and one end-to-end test per story.
4. **Hand back.** Each developer commits on its own branch, `r14/<number>-<slug>`, and reports:
   - the commit;
   - the AC-to-test matrix;
   - commands and counts;
   - any findings outside its scope.

   Developers don't push, open PRs or change GitHub issues.
5. **Integrate and validate.** The validator merges `r14/238-*`, `r14/89-*` and `r14/94-*` into `r14/integration`, in that order, and runs the checks under "Independent validation". Findings go back to the owning developer; the coordinator relays them, and the fix is retested on the integration branch.
6. **Deliver.** When every check passes, the coordinator:
   - records the results here;
   - pushes and opens a PR against `main`;
   - waits for CI and merges with a merge commit;
   - closes each issue with its AC evidence.

   If round 13 merges first, the integration branch merges `origin/main` and the suites are rerun before the PR.

**File ownership, to keep merges clean:**
- #238 owns `scripts/export.js` and its tests. Read `lib/storage/select.js`, but change it only if a shared helper is needed.
- #89 owns the name lookup in `lib/store.js` (`findPatient`, `findVersion` and a new `findPatients`), plus `lib/modelViews.js`, the `find_patient` tool in `lib/tools.js`, `lib/intake.js` and `agent-home/brain/brain.md`.
- #94 owns `lib/rx/dose.js` and any formula rendering in `public/`.

## #238 Export reads the configured authority

**Cause:** `scripts/export.js` requires `vetscribe.sqlite` in the data directory and builds the store with `createStore({ patientsPath, visitsPath })` and no `authority`. On a PostgreSQL deployment it either exports a stale historical SQLite file and writes the audit event there, or refuses outright on a fresh volume. Other scripts (`scripts/catalog.js`, `scripts/eval-record.js`) already pass `authority: configuredAuthority(env)`.

- **AC1.** When PostgreSQL is configured (`VET_STORAGE=postgres`), export a consistent snapshot from PostgreSQL even if a historical SQLite file is present, and write the `data.exported` audit event to the same authority.
  - Read both collections from one read snapshot (one `authority.read`, or `readState` if that is already one transaction), so a concurrent save can't split them.
  - Never open, create or migrate the SQLite file on this path.
- **AC2.** Verify the clinic binding.
  - A missing or unready authority refuses export without creating a database, leaking credentials (no connection string, password or host in output or audit) or leaving files behind.
  - Keep the existing permissions (directory `0700`, files `0600`, write `wx` then rename) and the audit-failure cleanup: no unaudited clinical bytes remain if the success event can't commit.
- **AC3.** Keep explicit SQLite export for development and cutover.
  - With SQLite selected (the default when `VET_STORAGE` is unset or `sqlite`), behaviour is unchanged, including refusing when there's no database file.
  - Decide in `plan.md` whether production mode with SQLite is allowed for export (SEC-03a refuses SQLite at startup in production), and test the decision.
- **AC4.** Testing:
  - unit coverage for choosing the backend;
  - integration coverage for both adapters and the audit-failure cleanup;
  - a command-line end-to-end test that seeds conflicting synthetic records (a "PostgreSQL patient" and a different "SQLite patient") and proves only the selected authority is exported.

| Test level | Assertions |
| --- | --- |
| Unit | Backend selection from `VET_STORAGE` and `VET_MODE`; refusal when PostgreSQL is configured but unready; no SQLite access when PostgreSQL is selected (AC1–AC3). |
| Integration | Real SQLite and real PostgreSQL (when `VET_PG_TEST_URL` is set) export the right rows; success and failure audit events land in the selected authority; failure cleanup leaves no files (AC1, AC2). |
| End-to-end | `npm run export` as a child process against disposable PostgreSQL with a conflicting SQLite file present: output has only the PostgreSQL patient, the PostgreSQL audit chain has `data.exported`, and the SQLite file is unchanged (AC1, AC4). |

## #89 Ambiguous patient names

**Cause:** `findPatient({ name, ownerName })` and the name branch of `findVersion` return the first match (`.find`), so the agent's `find_patient` tool and intake planning can read, or propose changes to, the wrong animal when several patients share a name.

- **AC1.** Add `findPatients({ name, ownerName })`, which returns every match, capped. Put the cap in a named constant and test it.
  - `find_patient` returns `{ ambiguous: true, candidates: [{ id, species, breed, ownerFirstName }] }` when more than one patient matches. Candidates are redacted like other model views: no owner surname, phone, email or address.
  - `agent-home/brain/brain.md` tells the agent to ask staff which patient is meant, and never to pick one.
- **AC2.** `planIntake` rejects ambiguous rows with a clear reason, for example "matches 2 existing patients; add id".
  - Rows with an explicit `id` are unaffected.
  - `findVersion`'s name branch must not silently pick one either: return an ambiguity signal, or refuse, so the approval path can't overwrite the wrong record.
- **AC3.** Testing:
  - two "Max" patients give an ambiguous result;
  - the upload row is rejected with a clear reason;
  - a single match still works;
  - the same name and the same owner give an ambiguous result too.

| Test level | Assertions |
| --- | --- |
| Unit | `findPatients` returns all matches and respects the cap; the redacted candidate shape; a single match is unchanged (AC1, AC3). |
| Integration | On real SQLite and PostgreSQL stores, the `find_patient` tool returns `ambiguous`; `planIntake` rejects the row; the `findVersion` name path refuses ambiguity (AC1, AC2). |
| End-to-end | Through the normal upload preview over HTTP, an intake row for "Max" with two existing Max patients is refused with the reason, and nothing is proposed or saved (AC2, AC3). |

**Agent instruction change:** `brain.md` is shipped agent behaviour. Run the clinical replay (`npm run test:eval -- --replay` with `VET_EVAL_API_KEY=''`) and the Rx replay, and record both results. CI runs the live clinical evaluation only when an evaluation key is configured, and none is today.

## #94 Dose formula arithmetic

**Cause:** `calculateDose` in `lib/rx/dose.js` computes with the exact weight in pounds (kg × 2.20462) but displays the weight rounded to 0.1, so the shown product doesn't match the shown result. For a 30 kg dog at 2 mg/lb, it shows 2 × 66.1 = 132.3, but 2 × 66.1 is 132.2.

- **AC1.** The formula shows the conversion explicitly, for example `30 kg × 2.20462 = 66.14 lb; 2 mg/lb × 66.14 lb = 132.3 mg`. Alternatively, it shows the weight with enough precision that the displayed product rounds to the displayed result.
  - Choose in `plan.md`, preferring the explicit conversion because a vet can check every step.
  - Per-kg doses need no conversion, but the same arithmetic property must hold.
  - Ranges (min–max) show both ends consistently.
- **AC2.** A property test: for every label fixture and a range of weights, re-evaluating the shown formula using only the displayed numbers gives the displayed result to 0.1 mg.
  - Include the weights where rounding bites, such as 30 kg, and edge weights at the minimum and maximum accepted values.
  - The calculated dose itself (`minMg` and `maxMg`) must not change.

| Test level | Assertions |
| --- | --- |
| Unit | The 30 kg carprofen example; the per-kg path; ranges; the property test across fixtures and weights (AC1, AC2). |
| Integration | The Ask Rx response pipeline (validation and safety alerts) carries the new formula unchanged into the recommendation payload (AC1). |
| End-to-end | A browser or HTTP test of Ask Rx with a replayed recommendation shows the explicit formula, and its numbers multiply out (AC1). |

**Rx change:** this changes `lib/rx/`. Run the Rx replay and record the result. Ask Rx enablement is tied to a behaviour digest, so check whether the digest changes and report it. A changed digest means the owner must record a new live Rx report before re-enabling Ask Rx in any clinic.

## Independent validation

The validator is a Claude worker on `r14/integration`.

**Review:**
- Review each diff and spec against the live issue.
- Check that each test fails without its fix: revert the production change locally and confirm red.
- Look for edge cases:
  - **#238:** concurrent writes during export, PostgreSQL down mid-export, the clinic binding mismatched, an unwritable `--out`, and no secrets in output.
  - **#89:** case and whitespace variants of names, cap boundaries, redaction of candidates, the MCP proposal path and the approval path through `findVersion`.
  - **#94:** fractional, very small and very large weights, ranges, per-kg against per-lb, and phases with frequency text.

**Commands:**
- `npm ci`
- `npm test`, without PostgreSQL and with a disposable PostgreSQL 16 (`VET_PG_TEST_URL`; generate its password with `openssl rand -hex 16`)
- both eval replays (`VET_EVAL_API_KEY=''`)
- `npm run test:browser`, plus the Docker and archive suites where available
- `node scripts/audit-gate.js`
- `git diff --check origin/main...HEAD`

Record the commands, the exact commit, counts and any skips in `specs/round-14-validation/converge.md`.

**Findings:**
- Send story regressions to the owning developer, through the coordinator.
- Report confirmed defects outside the three stories, with synthetic reproduction and acceptance criteria. The coordinator decides whether to file them.

**Completion gate:** an issue is closed only after its checks pass on the integrated head, CI passes on the PR, and the PR is merged.

## Results

All three bugs were fixed test-first by parallel Claude developers. A Claude validator integrated and accepted them, with no merge conflicts. Full evidence is in [`specs/round-14-validation/converge.md`](../../../specs/round-14-validation/converge.md) and each story's `specs/<n>-*/converge.md`.

| Issue | Outcome | Main change |
| --- | --- | --- |
| #238 | Accepted | With PostgreSQL configured, export reads only PostgreSQL in one read and audits there. It refuses an unready, unbound or mismatched authority with no database, credentials or files left behind. Production allows SQLite export only with an explicit `VET_STORAGE=sqlite`. |
| #89 | Accepted | `findPatients` returns up to 10 matches. A single-record name lookup refuses ambiguity (`PATIENT_AMBIGUOUS`). `find_patient`, in chat and over MCP, returns redacted candidates and records every candidate as disclosed. Intake rejects ambiguous rows at preview and at confirm. |
| #94 | Accepted | Per-pound formulas show the conversion (`30 kg × 2.20462 = 66.14 lb; 2 mg/lb × 66.14 lb = 132.3 mg`). A property test across 28 fixtures × 146 weights, plus 1,500 random cases, re-multiplies the displayed numbers. Calculated doses are unchanged. |

**Verification on the validated code (448acc5):**

| Check | Result |
| --- | --- |
| `npm test` without PostgreSQL | 1,546 pass, 0 fail, 38 PostgreSQL-only skips |
| `npm test` with PostgreSQL 16 | 1,669 of 1,669 |
| Clinical replay | 36 cases; capture 100%, safety 100% |
| Rx replay | 24 of 24 |
| Browser | 60 of 60 |
| Docker | 29 of 29 |
| Archive | 17 of 17 |
| Audit gate, `git diff --check`, actionlint | Pass |

**Mutation checks:** reverting each production change turned its story's tests red.

**After V-8 (3dbe920):** the export tests passed 35 of 35 with PostgreSQL, and `npm test` without PostgreSQL passed 1,548 with 0 failures and 38 skips.

**Findings:**

| ID | Severity | Story | Resolution |
| --- | --- | --- | --- |
| V89-1 | Important | #89 | Stored names with extra whitespace escaped the ambiguity check. The validator fixed it test-first (448acc5); the #89 developer reviewed and accepted the fix. |
| V-8 | Important | #238 | A leftover `.clinic-id` marker let export bind an unbound authority, on SQLite and PostgreSQL. Reproduced and fixed test-first (3dbe920): export now refuses and never touches the marker. |
| MCP disclosure | Important | #89 | An ambiguous MCP `find_patient` recorded no disclosed ids. Fixed test-first (d19b0f7). |
| Nested `--out` cleanup | Important | #238 | Failure cleanup left new parent directories behind. Fixed test-first (eb4c16e). |
| V-3 | Important, pre-existing | #94 area | No plausible-weight bound: 0.0000001 kg gives a 0.0 mg dose. Filed as [#239](https://github.com/jbaker7989/VetManagementService/issues/239); needs an owner clinical decision. |
| V-4 | Nit | #238 | Trailing whitespace in evidence. Fixed. |
| V-5 | Nit | #94 | A 1e15 kg weight now calculates where `main` refused; `minMg` and `maxMg` match `main` on all 810 compared phases. Covered by #239. |
| V-6 | Nit | #89 | A name-only upload row still creates a new patient when same-name patients exist. Product decision, unchanged since #88. |
| V-7 | Nit | #89 | No truncation flag at the 10-match cap. |
| V-8 race | Nit | #238 | A marker created between the export check and the store opening would still be migrated. Closing it needs a read-only binding API in `lib/store.js`, and the race needs local write access to the data directory. |

**Owner action (Ask Rx and clinical eligibility):**
- Both behaviour digests changed:
  - clinical: `63a7648e…` to `a721937e…`;
  - Rx: `67b8f6cb…` to `d5f7e00e…`.
- Before re-enabling Ask Rx or backup-model eligibility, record one new live clinical report and one new live Rx report against the integrated digests. These are paid model calls.

**Round 13:** it was still in progress in another session at delivery, and `main` had not moved from `04b5977`.
