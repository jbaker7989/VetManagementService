# Round 14 independent validation: #238, #89 and #94

**Validator:** Claude worker (task_d6a7c584d14e). **Branch:** `r14/integration`, from `r14/plan` 4cf9e13.
**Merged head:** `7203094`. **Validated code head:** `448acc5`, which is the merges plus the validation fix V89-1. This file is committed on top of that and changes only docs.
**Environment:** Node v24.20.0 on Darwin arm64 with Docker. PostgreSQL was a throwaway `postgres:16` container on a random local port (127.0.0.1 only). Its password came from `openssl rand -hex 16`, it was passed only in `VET_PG_TEST_URL`, and the container was removed afterwards. The password appears in no log. Synthetic data only, with no paid model calls or API keys.

## Merge record

| Order | Branch | Head | Merge commit | Conflicts |
| --- | --- | --- | --- | --- |
| 1 | `r14/238-export-configured-authority` | eb4c16e | 0ecfb0c | none |
| 2 | `r14/89-ambiguous-patient-names` | d19b0f7 | 7e18082 | none |
| 3 | `r14/94-dose-formula-arithmetic` | 018a5dd | 7203094 | none |

Each merge used `git merge --no-ff`. The stories touch disjoint files, as the plan's file ownership intended, so there was nothing to resolve.

Validator commit `448acc5`:
- fixes V89-1, test first: the name lookup now ignores surrounding and repeated whitespace;
- strips trailing whitespace from `specs/238-export-configured-authority/evidence/red.log` (V-4), so `git diff --check` is clean.

## Commands and counts

| Command | Commit | Tests | Pass | Fail | Skip | Result |
| --- | --- | --- | --- | --- | --- | --- |
| `npm ci` | 7203094 | – | – | – | – | exit 0 |
| `npm test` without PostgreSQL (`env -u VET_PG_TEST_URL`) | 7203094 | 1581 | 1543 | 0 | 38 | pass; all 38 skips are PostgreSQL-only |
| `VET_PG_TEST_URL=<throwaway pg16> npm test` | 7203094 | 1666 | 1666 | 0 | 0 | pass |
| `npm test` without PostgreSQL | **448acc5** | 1584 | 1546 | 0 | 38 | pass; all 38 skips are PostgreSQL-only |
| `VET_PG_TEST_URL=<throwaway pg16> npm test` | **448acc5** | 1669 | 1669 | 0 | 0 | pass |
| `VET_EVAL_API_KEY='' npm run test:eval -- --replay` | 7203094 and 448acc5 | 36 cases | 36 | 0 | – | PASS; capture 100.00%, safety 100.00% |
| `VET_EVAL_API_KEY='' npm run test:eval -- --suite rx --replay` | 7203094 and 448acc5 | 24 cases | 24 | 0 | – | PASS; every Rx count is full |
| `npm run test:browser` (no `QA_CHROME`) | 7203094 | 60 | 0 | 60 | 0 | environment only: every test asserts "Set QA_CHROME" |
| `QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser` | 7203094 and 448acc5 | 60 | 60 | 0 | 0 | pass |
| `npm run test:docker` | 7203094 | 29 | 29 | 0 | 0 | pass |
| `npm run test:archive` (no `VET_PG_TEST_URL`) | 7203094 | 17 | 16 | 0 | 1 | pass; the skip is db09-archive, which needs `VET_PG_TEST_URL` |
| `npm run test:docker` | 448acc5 | 29 | 29 | 0 | 0 | pass |
| `VET_PG_TEST_URL=<throwaway pg16> npm run test:archive` | 448acc5 | 17 | 17 | 0 | 0 | pass (db09-archive ran) |
| `node scripts/audit-gate.js` | 7203094 and 448acc5 | – | – | – | – | exit 0; "PASS: no unallowlisted high or critical advisories"; no allowlist entries |
| `git diff --check r14/plan...HEAD` | 7203094 | – | – | – | – | **fail**: 12 trailing-whitespace lines in #238's `evidence/red.log` (V-4) |
| `git diff --check r14/plan...HEAD` | 448acc5 | – | – | – | – | clean |
| `actionlint` (`/opt/homebrew/bin/actionlint`) | 7203094 and 448acc5 | – | – | – | – | exit 0 |

## Behaviour digests

The digests come from `rxBehaviorDigest()` (`lib/rx/behavior.js`) and `clinicalBehaviorDigest()` (`lib/eval/clinicalReport.js`). `main`'s values were computed in a detached worktree of `main`.

| Digest | `main` 04b5977 | `r14/integration` 7203094 | 448acc5 |
| --- | --- | --- | --- |
| Clinical | `63a7648e8422e650190942e79cf2dd006b49c2fec87dca36d3956baafae06355` | `a721937eb76214e7efa9fc2f4d0e50d75ee7723ec7b833fc4419cf8e998b02fe` | unchanged from 7203094 |
| Rx | `67b8f6cb1e906b4e195e2a21e2cb865c8b4c43dd1278406c4759182ba6b792b6` | `d5f7e00e2a1740eb7838fcf16af80f8d00dfeeb1ae954444b9f9bd7237970b37` | unchanged from 7203094 |

- **Clinical:** `a721937e…` matches the value #89 reported.
- **Rx:** neither branch's reported value is the integrated value. #89 reported `780e2460…` and #94 reported `d93166c4…`, each alone. The integrated value is `d5f7e00e…`, because #89 (`lib/tools.js`, `lib/modelViews.js`) and #94 (`lib/rx/dose.js`) both feed the Rx digest.
- V89-1 changes only `lib/store.js`, which neither digest hashes.
- **Owner action:** record a new live clinical report and a new live Rx report against these integrated digests before re-enabling Ask Rx or clinical eligibility. One Rx report at `d5f7e00e…` covers both stories.

## Mutation checks (production change reverted locally, never committed, then restored)

These ran against the PostgreSQL 16 container in a scratch worktree of 7203094.

| Story | Mutation | Story tests | Result |
| --- | --- | --- | --- |
| #238 | full revert of `scripts/export.js` to `r14/plan` | 17 run: 4 pass, 13 fail (the unit file fails to import `exportBackend`) | red |
| #238 | B1: PostgreSQL authority not passed (`authority = undefined`) | 23: 12 pass, 11 fail | red |
| #238 | B2: clinic binding not verified | 23: 20 pass, 3 fail | red |
| #238 | B3: driver error passed through on unready storage | 23: 21 pass, 2 fail | red |
| #238 | B4: only the leaf `--out` directory cleaned | 23: 21 pass, 2 fail | red |
| #238 | B5: D3 off (production with `VET_STORAGE` unset is allowed) | 23: 20 pass, 3 fail | red |
| #89 | full revert of the 6 production files to `r14/plan` | 6 run: 1 pass, 5 fail (files fail to import `findPatients`) | red |
| #89 | M1: `findPatient` name branch picks the first match | 18: 14 pass, 4 fail | red |
| #89 | M2: `findPatientForModel` never returns `ambiguous` | 18: 9 pass, 9 fail | red |
| #89 | M3: `planIntake` never ambiguous | 18: 13 pass, 5 fail | red |
| #89 | M4: MCP `find_patient` records only a single disclosed id | 18: 17 pass, 1 fail | red |
| #89 | M5: cap 10 → 11 | 18: 17 pass, 1 fail | red |
| #89 | M6: candidates carry the full owner name and phone | 18: 12 pass, 6 fail | red |
| #89 | M7: `findVersion` name branch picks the first match | 18: 14 pass, 4 fail | red |
| #94 | revert `lib/rx/dose.js` to `r14/plan` | 32 (`rx-dose-formula`, `rx-dose`): 22 pass, 10 fail | red |
| V89-1 | revert `lib/store.js` to 7203094 | 3 (`ambiguous-patient-names-whitespace`): 0 pass, 3 fail | red |

With each change restored, the story tests pass: #238 23/23, #89 18/18 (21/21 with V89-1), #94 32/32.

## Acceptance criteria review

### #238 (export reads the configured authority): **accept**

- **AC1:** met.
  - `exportCollections` passes `selectAuthority(readStorageConfig(env))`, and the SQLite existence check runs only when no authority is selected.
  - Both collections come from one `authority.read` (PostgreSQL `REPEATABLE READ READ ONLY`). The audit event goes through the same store.
  - Probe on real PostgreSQL 16: 12 exports interleaved with a concurrent writer that saves patient+visit pairs. Patient/visit counts went `2/0 … 13/11`, every visit's patient was in the same export, and no split snapshot occurred.
- **AC2:** met.
  - Binding mismatch, unready storage, an unwritable `--out` and nested `--out` cleanup are tested and survive mutation (B2–B4).
  - Independent CLI probes against the real container: a wrong database, a wrong password and an unmigrated database each exit 1 with the fixed line only. Each output contains no password, host, port or `postgres://`, no files were left behind, and no `vetscribe` schema was created (no DDL).
  - PostgreSQL lost after the read is covered by the real-PostgreSQL success-audit-failure test: files are discarded.
- **AC3:** met. SQLite default and explicit export are unchanged, including refusing a missing database (probe: exit 1, nothing created in a read-only `--out` parent). D3 is decided and tested (B5).
- **AC4:** met. There are unit, real-adapter integration and `npm run export` child-process e2e tests, the e2e with conflicting "PostgreSQL patient" and "SQLite patient" records.

### #89 (ambiguous patient names): **accept, with fix V89-1 applied on the integration branch**

- **AC1:**
  - `findPatients` is capped by `MAX_PATIENT_MATCHES = 10` and tested at 11 rows.
  - Candidates are `{ id, species, breed?, ownerFirstName }`, and M6 proves the redaction test is live.
  - Both `brain.md` and the tool descriptions tell the agent to ask staff and never pick.
  - The MCP path records every candidate as disclosed (M4).
- **AC2:**
  - `planIntake` rejects with "matches N existing patients; add id", and id rows are unaffected.
  - `findVersion` throws `PATIENT_AMBIGUOUS` (M7).
  - The confirm-time re-plan rejects a row that has become ambiguous (integration C5).
  - Test doubles without `findPatients` fall back to the single lookup (probe: view and plan behave as before).
- **AC3:** two Max patients, an upload rejection, a single match, and the same name with the same owner are all tested at three levels.
- **Whitespace variants were a real gap (V89-1)**, now fixed. See below.
- **Developer finding (a): name-only upload rows create a new patient even when same-name patients exist.** Not a defect in #89's scope.
  - The issue's AC2 covers rows matched by pet and owner name, and a row with no owner name never matched an existing patient (C2, unchanged since #88).
  - Whether to warn about possible duplicates on the preview is a product decision. This is a separate enhancement (V-6).
- **Developer finding (b): `patientMatches` doesn't trim stored names.** This **is** in #89's scope: the plan gives #89 ownership of the name lookup in `lib/store.js`, and it defeats AC1's "never return an arbitrary one of several".
  - **Reachability:** the agent's `upsert_patient` path stores names untrimmed (only control characters are stripped), and legacy imports can carry padding.
  - **Probe:** with stored `"Max "` (dog) and `"max"` (cat), `find_patient {name:"Max"}` returned the cat as the only match, and `{name:" max "}` returned `null`, so the agent would propose a duplicate.
  - Fixed as V89-1.

### #94 (dose formula arithmetic): **accept**

- **AC1:** met. Per-lb phases show `30 kg × 2.20462 = 66.14 lb; 2 mg/lb × 66.14 lb = 132.3 mg once daily.`. Per-kg phases show the recorded weight unrounded. Ranges show both ends. Loading and maintenance phases each carry their frequency text (probe on 21 CFR 520.1367 and 520.304).
- **AC2:** the property test covers every fixture plus random rates and weights, and survives mutation.
- **Independent probe:** `minMg`/`maxMg` compared with `main`'s `dose.js` over 30 fixtures × 29 weights (1e-7 kg to 1e21 kg; 810 calculated phases).
  - `minMg`, `maxMg`, `isRange`, `label` and `frequencyText` are identical wherever `main` calculated.
  - The only differences are V-5: at 1e15 kg, `main` refused with `numeric-result-out-of-range` and the branch calculates.
- **Edge displays:**
  - fractional: `4.567 kg × 2.20462 = 10.07 lb; 0.25–1 mg/lb × 10.07 lb = 2.5–10.1 mg`;
  - huge: `12345.678 kg … = 27217.53 lb; … = 54435.1 mg`;
  - 1e21 kg: still refused;
  - tiny: `0.0000001 kg × 2.20462 = 0.00 lb; 2 mg/lb × 0.00 lb = 0.0 mg`. This is arithmetically consistent, but see V-3.
- **Weight plausibility bound:** needed, but not as part of #94. No layer bounds `weightKg`: `lib/schema.js` is `z.number()`, and `confirmPatientWeight` and `calculateDose` only require a positive finite number. A staff-confirmed weight of 0.0001 kg therefore yields a "calculated" 0.0 mg dose over HTTP. This existed before #94, which only changes the display, so it is a separate issue (V-3).

## Findings

| ID | Severity | Story | Evidence | Proposed fix / status |
| --- | --- | --- | --- | --- |
| V89-1 | Important | #89 | Stored `"Max "` and `"max"`: `find_patient {name:"Max"}` returned one as the only match, `" max "` found none, and `planIntake` updated one Max. The stored names come from agent `upsert_patient` (untrimmed) or legacy import. This breaks AC1/AC2's "never pick an arbitrary one". | **Fixed in 448acc5, test first.** `lib/store.js` `patientMatches` now compares `trim()`, whitespace-collapsed, lower-cased pet and owner names, and a blank name matches nothing. New `test/ambiguous-patient-names-whitespace.test.js` has unit, real-SQLite integration and HTTP-upload e2e cases: red 0/3 before, green 3/3 after. Full suites rerun green. The owner developer should review. |
| V-3 | Important (separate issue, existed before round 14) | #94 area | `weightKg` has no plausibility bound (schema, `confirmPatientWeight`, `calculateDose`). 1e-7 kg or 0.001 kg gives a "calculated" 0.0 mg dose, reachable through the patient record and Ask Rx. | File a new issue. Bound recorded weights (for example 0.01–1000 kg, a clinical policy choice) in the schema and `confirmPatientWeight`, and have `calculateDose` refuse a result that rounds to 0.0 mg as `weight-implausible`. Add unit, HTTP and Ask Rx e2e tests. |
| V-4 | Nit | #238 | `git diff --check r14/plan...HEAD` failed at 7203094: 12 trailing-whitespace lines in `specs/238-…/evidence/red.log`. CI doesn't run the check, but the plan's validation does. | **Fixed in 448acc5** (whitespace stripped, content otherwise identical). |
| V-5 | Nit | #94 | At absurd weights (1e15 kg) `main` refused `numeric-result-out-of-range` because it rounded the displayed pounds through `Number`. The branch formats with BigInt and calculates, contrary to plan.md's "refusals … unchanged". `minMg`/`maxMg` are unchanged wherever `main` calculated, and 1e21 kg still refuses. | Accept, and note it in plan.md. V-3's bound removes it. |
| V-6 | Nit (separate enhancement) | #89 | Developer finding (a): a name-only upload row (no owner) creates a new patient even when same-name patients exist (C2, behaviour from #88). | Product decision. Optionally warn "N existing patients share this name" on the upload preview. |
| V-7 | Nit | #89 | At 11 or more matches, `find_patient` returns 10 candidates with no truncation flag, and the upload reason says "at least 10" even at exactly 10. | Optionally add `truncated: true` when the cap is hit, and say "at least" only when `findPatients` was cut off (query `limit + 1`). |
| V-8 | Nit (host files only) | #238 | Code read, not reproduced: on the PostgreSQL path, `checkReady` → `getClinicBinding` still honours a leftover legacy `.clinic-id` marker in `--data-dir`. It writes that clinic into PostgreSQL meta and renames the marker, so export can bind an unbound authority, contrary to D2 "verified, never created". Reachable only by placing that file. The server does the same at startup. | Optionally pass a read-only binding check for export (read `meta.clinic_id` without migrating the marker), with a unit test using the fake loaders. |

No blockers. Nothing outside the three stories was changed except V89-1's one function (owned by #89) and V-4's log whitespace.

## Verdict

| Story | Verdict |
| --- | --- |
| #238 | accept |
| #89 | accept with V89-1 (fixed on `r14/integration` at 448acc5; the owner should review it) |
| #94 | accept; V-3 to be filed separately |

**Owner actions before delivery:**
- record new live clinical and Rx reports for the integrated digests;
- file V-3 (weight plausibility).
