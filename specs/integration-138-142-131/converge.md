# Codex integration validation: #138, #142, #131

Date: 2026-12-25. Integration branch: `jbaker7989/codex-integrate-138-142-131`.
Both independent UI findings have owner fixes integrated. All local gates pass; no unresolved review findings remain.
Final publication and exact-head CI are recorded on the integration PR and the three issues after verification.
No merge or deployment is authorized or performed. Parent feature #133 stays open.

## Provenance and scope

The coordinator confirmed all dependency workers and the independent #131 re-review settled before integration
(`msg_5d394a2f0672`). `git fetch origin` resolved main to
`1b0ab46172749e5531d11494568a12c7f2cf922d`; all three story branches have exactly that merge base.
This was already a clean Orca child worktree, on its own integration branch. No command wrote to the unrelated dirty
planning checkout. Only the three story branches, their batch plan, and integration review/tests/evidence are included.

| Story | Integrated source commits | Converge / original RED evidence |
| --- | --- | --- |
| #138 | `7fefa7f`, `0c8346b`, `fbeb66f`, `7028446b199c17daae0c71b05ce8993758a8b8b2` | [converge](../138-db-05/converge.md), [RED](../138-db-05/evidence/red.log), [stale assertion RED](../138-db-05/evidence/stale-proposal-flake-red.log), [reset RED](../138-db-05/evidence/roster-reset-red.log), [pagination RED](../138-db-05/evidence/roster-paging-red.log) |
| #142 | `5c2de97` | [converge](../142-db-09/converge.md), [RED](../142-db-09/evidence/red.log) |
| #131 | `d755d88`, `2abe94e` | [converge](../131-recovery-species-guard/converge.md), [RED](../131-recovery-species-guard/evidence/red.log), [PG RED](../131-recovery-species-guard/evidence/red-postgres.log), [review RED](../131-recovery-species-guard/evidence/red-review.log), [PG review RED](../131-recovery-species-guard/evidence/red-review-postgres.log) |

The three branches contained byte-identical `plan-issues-138-142-131.md` (both `git diff branch:path branch:path`
comparisons returned empty). Initial `git diff --check origin/main` found Markdown hard-break spaces and an EOF blank
line in that plan, and trailing spaces in captured logs. The coordinator explicitly authorized cosmetic normalization
(`msg_c804dc0baea3`), also normalizing the root plan. Only trailing whitespace/EOF blank lines were removed from the
integrated copies; plan meaning, test output and assertions are unchanged.

Integration order was #138 → #142 → #131, then the two settled #138 UI follow-ups. The only production conflict was
`migratePostgres`: all three revocation loops (existing append-only, new catalog immutability, roster/pointer
no-delete) are preserved, followed by archive-reader grants, then COMMIT. #138 alone adds
`004-roster-catalog.sql`; #142 adds no numbered migration. #131's `lib/store.js` changes merged with #138's dynamic
catalog accessor and were reviewed together.

## Acceptance criteria and test-first gate

Read `AGENTS.md`, the constitution, batch plan, all three spec/plan/tasks/converge sets, and the live issue bodies
with `gh issue view {138,142,131} --json number,title,state,body`. All issues were OPEN. The issue's compound bullets
are expanded into the numbered ACs in each story spec; no acceptance criteria were dropped.

| Issue acceptance | Exact executable evidence (all in the focused/full runs below) |
| --- | --- |
| #138 roster table and DEA pair | `roster-domain-unit.test.js`; `roster-catalog-integration.test.js`: "admin add/edit/deactivate is audited by field name, DEA masked, tenant-bound and never deleted" on SQLite and PostgreSQL; contract "#138 roster rows" |
| #138 admin API/UI, add/edit/deactivate, no delete | `roster-catalog-e2e.test.js`: "e2e AC2/AC3: an admin adds, edits, deactivates and reactivates a vet through the API; others are refused; audit is masked"; `roster-ui.test.js`; `browser/roster.browser.test.js` (Clear and successful Save); `browser/roster-independent.browser.test.js` (independent Clear reproduction) |
| #138 audit before/after fields, DEA masking | Same integration and API E2E assert revision before/after, field-only metadata, no raw DEA in responses/events/revisions; non-admin/machine/anonymous and cross-clinic denials; stale revision 409 |
| #138 one-time import | `roster-catalog-integration.test.js`: "the one-time roster import is atomic, fail-closed and idempotent", both adapters; duplicate/bad DEA unit tests |
| #138 reviewed versioned catalog tables, hashes/idempotence | `catalog-artifacts-unit.test.js`; integration "catalog load is idempotent by version and manifest hash and refuses mismatches without partial rows"; E2E "e2e AC5–AC8: the catalog CLI loads and activates a reviewed version and the running app serves it; refusals keep the active version" |
| #138 runtime DB reads, transactional audited activation, age/flags/gates | Integration "activation is one audited transaction; failures, staleness and races leave a consistent active version" and "deploy loads the reviewed artefacts once and never undoes an operator rollback", both adapters; AC5–AC8 E2E; `catalog-gates.test.js`, `catalog-flags.test.js`, `rx-catalog-age.test.js` |
| #142 reader identity through read port, unchanged retained tables/five-year policy | `archive-reader-unit.test.js`: exact policy inventory; `archive-reader-integration.test.js`: "the reader source reads the exact retained rows through the read port and the chains verify"; "the retained archive cycle exports through the reader identity and verifies"; `archive-reader-e2e.test.js`: "archive health reads the retained tables through the archive-reader identity and fails closed without it"; local-provider `archive/archive-reader-pg.archive.test.js` |
| #142 app cannot delete retained/audit rows; no purge; SQL migration guard | Integration "the reader role can SELECT only the allowlist, and no role can change or remove retained or audit rows"; actual app/reader/owner SQL; `retention-integration.test.js` planted SQL guard; unit retention inventory; E2E "mutations attempted with the archive-reader identity are denied, safely, and change nothing" |
| #131 revert/restore post-operation species check, visit-only refusal | `recovery-species-unit.test.js`; `recovery-species-integration.test.js` revert/restore/valid/malformed/race scenarios on both adapters; `recovery-species-e2e.test.js`: "the recovery CLI refuses an unsafe species revert/restore and only a reasoned override proceeds, audited" |
| #131 explicit force-prescription plus bounded reason, protected reason/audit | Same integration/E2E assert no flag, `--force`, missing/blank/9/10/500/501-char reason cases, trimmed reason, exact override count/scope/causation/request ID, no free-text reason in audit, protected revision, repeat behavior |
| #131 converted TODO; runbook | `extra-label-retest3.test.js` real "follow-up #131" test; zero TODO in final suites; README and production runbook recovery sections inspected |
| #131 independent missing-patient/race/snapshot re-review | Unit missing-patient-with-withdrawal-time case; E2E "restoring a valid snapshot that orphans an extra-label visit is refused and changes nothing"; integration "a race refused inside the transaction commits no safety snapshot (revert and restore)", both adapters (also asserts successful snapshots equal the transaction's pre-state) |

Each story has distinct NEW unit, integration and end-to-end automated tests. #138's original unit (12), integration
(both adapters) and API/CLI E2E tests failed before implementation with missing exports/modules and missing port
operations, as recorded in its RED log. #142's unit/integration failed before the reader module existed; its two CLI
E2Es reproduced the old permissive reader behavior, including health exiting 0 without a reader URL. #131's unit
stub failed as not implemented, integration/retest3 reproduced missing expected rejection, and CLI E2E failed its
new contract before implementation. The #131 follow-up RED logs separately reproduce the orphan acceptance and
snapshot leakage on both adapters. These are historical RED logs, inspected rather than represented as new runs.

## Independent review and security boundaries

- **Schema and contracts:** migrations are lexically ordered 001–004 and checksummed per file; 004 references its
  version parent before children and pointer. The table-copy registry places versions before children/activation/
  pointer, and meta last. SQLite-to-PG cutover verifies canonical counts/checksums for all eight new tables. Real
  adapter contract inventory includes the new operations. No #142 migration-number collision exists.
- **Combined grants:** new `test/batch138142-grants-integration.test.js` replays the real runner twice and checks
  reader SELECT against EVERY registry table, not merely the pre-#138 inventory. It proves no reader access to roster
  or catalog, and verifies all catalog immutable and roster/pointer delete/truncate app privileges remain denied.
  A fresh-schema invalid-reader test proves the entire 004 DDL and app grants roll back, then migration succeeds with
  the correct identity. 2/2 pass; this supplements both stories' RED-first tests.
- **Identity/tenancy:** trusted OIDC staff admin is required for roster writes; machine, desk, vet, anonymous and
  clinic-B actors are refused. Actor clinic is checked against write-once database binding inside writes. Reader has
  a separate pool and actual LOGIN identity; preflight checks effective/inherited/column privileges, owner/superuser,
  schema, allowlist and clinic binding before retained rows. Missing/revoked/drifted grants and safe error codes are
  tested. Reader lifecycle closes its owned authority/pool; archive CLI awaits it.
- **DEA and immutable history:** API roster view and protected roster revisions mask DEA; event metadata contains
  field names only. Consumer-only raw DEA remains available to the existing prescribing workflow. App and reader
  cannot UPDATE/DELETE/TRUNCATE retained/audit rows, owner triggers also refuse, and chain digests remain unchanged.
  No purge path or five-year policy change was introduced.
- **Catalog:** bytes/size and SHA-256 checks precede writes; required, absent, unlisted, mismatched and malformed
  artifacts are covered. Load and activation each commit atomically with audit. Concurrent activation produces one
  event; injected beforeCommit failure preserves the old pointer. Runtime bundles come from DB with file fallback
  disabled by production startup; refresh advances the process view. Age/flags and DB-relative gates use that view.
  A rollback activates prior immutable data and survives restart; source/build-only gates retain existing scope.
  Spec clarification 13 incorrectly said a free-text reason accompanied `--accept-gates`; the issue requires no such
  input and the existing CLI/runbook consistently use the closed audit reason `approved`. That sentence is corrected
  to match the documented approval contract, without changing CLI behavior or the distinct #131 bounded-reason rule.
- **Recovery:** the shared #52 evaluator judges the exact affected post-operation visits, leaves unrelated legacy
  state alone, and fails missing patients closed even with withdrawal time. Snapshot ID/body/hash/shape/duplicate ID/
  clinic validation precedes apply; corrupt bodies are quarantined. `--force` does not waive prescription checks.
  Only force-prescription plus a trimmed 10–500-character reason permits the audited override. Both guards rerun
  inside the write. Safety snapshot allocation, insert, prune and recovery apply use that SAME transaction and state;
  transaction failure/refusal cannot publish a snapshot. Revert orphan/removal boundaries remain in place.
- **Lifecycle:** initial reference-data load gates API/readiness at 503 and retries after storage recovers, without
  blocking listen. Docker PostgreSQL deploy/restart/graceful stop, read-only/malformed storage readiness, open-race,
  health and shutdown tests pass. No test timeout was increased.

### Independent finding fixed before completion

P2 #138: `form.addEventListener("reset", () => setTimeout(reset))` called a helper which itself called `form.reset()`.
Clear and successful submit created an endless reset loop and erased new typing. Independent Chromium test observed
125 reset events in 500 ms and empty subsequent input ([RED](evidence/roster-reset-red.log)). It originally ran under
`test/browser/roster.browser.test.js` and was renamed to `roster-independent.browser.test.js` to preserve the owner's
separate follow-up tests. The coordinator assigned the owner fix; `fbeb66f` separates leave-edit-mode from reset.
The owner recorded RED/GREEN for Clear and Save. Final independent/browser validation is below.

## Environment and commands

Node `v24.20.0`; npm `12.1.0`; Darwin arm64; Google Chrome `159.0.8154.113`; Docker Engine/client `29.10.2`,
Docker Desktop `4.103.0`, Compose `v5.8.1`; gh `2.106.1`. PostgreSQL `16.15` (Debian 16.15-1.pgdg13+2),
image `postgres:16`, digest `sha256:9e2cf6287f25c3151f4c9421ccce2b17f3e60061c111a29165e0d2cdd9ff0a97`.
Local Versity S3 Gateway fixture `v1.12.0` (Object Lock), ephemeral synthetic identities and anonymous volumes removed.
No live FDA or production provider was called. Replays use committed captures; archive provider is local only.

`npm ci` succeeded (244 packages, 245 audited); reported two moderate advisories and blocked optional install scripts
(esbuild, fsevents, protobufjs). `node scripts/audit-gate.js` passes with no unallowlisted high/critical advisories.
The repository has no Actions secrets (`gh secret list --json name` returned `[]`); CI's live-eval steps require a
nonempty `VET_EVAL_API_KEY` and are expected to skip. No secrets or workflow policy were changed for this task.

All test outputs below are in [evidence/](evidence/). In the exact commands, `PG` means the synthetic local assignment
`VET_PG_TEST_URL=postgres://postgres:integration-test-only@127.0.0.1:56098/postgres`, and `CHROME` means
`QA_CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'`. `caffeinate -i` wrapped the initial runs;
`caffeinate -dimsu` wrapped reruns/final runs. It changes host wake assertions, not test deadlines.

PostgreSQL fixture setup:
`docker run -d --name vetscribe-integration-138-142-131 -e POSTGRES_PASSWORD=integration-test-only -p 127.0.0.1::5432 postgres:16`;
`docker port vetscribe-integration-138-142-131 5432` → `127.0.0.1:56098`;
`docker exec vetscribe-integration-138-142-131 psql -U postgres -Atc 'SELECT version()'`.

| Exact command (with assignments above) | Result | Log |
| --- | --- | --- |
| `npm ci` | exit 0 | `npm-ci.log` |
| `PG node --test --test-concurrency=2 test/roster-domain-unit.test.js test/catalog-artifacts-unit.test.js test/roster-catalog-integration.test.js test/roster-catalog-e2e.test.js test/roster-ui.test.js test/archive-reader-unit.test.js test/archive-reader-integration.test.js test/archive-reader-e2e.test.js test/recovery-species-unit.test.js test/recovery-species-integration.test.js test/recovery-species-e2e.test.js test/extra-label-retest3.test.js test/storage-contract.test.js test/postgres-authority.test.js test/migrate-sqlite-to-pg-unit.test.js test/migrate-sqlite-to-pg-integration.test.js` | 149/149, no skip/TODO | `focused.log` |
| `PG node --test test/batch138142-grants-integration.test.js` | 2/2 | `combined-grants.log` |
| `PG node --test --test-concurrency=2 test/storage-contract.test.js test/postgres-authority.test.js test/batch138142-grants-integration.test.js test/*catalog*.test.js test/roster*.test.js test/*archive*.test.js test/*retention*.test.js test/recovery-species*.test.js test/extra-label*.test.js test/clinic-identity.test.js test/audit-identity.test.js test/staff-access-audit.test.js test/prescriber-approval.test.js test/health.test.js test/shutdown.test.js` | 384/384, no skip/TODO | `integrated-focused.log` |
| `PG npm test -- --test-concurrency=2` (initial, before two added grant tests) | 1271: 1265 pass, 3 fail, 3 cancelled; host sleep diagnosis below | `full-postgres.log` |
| `PG npm test -- --test-concurrency=2` (awake rerun) | 1273/1273, no skip/TODO | `full-postgres-rerun.log` |
| `env -u VET_PG_TEST_URL npm test -- --test-concurrency=2` | 1214: 1193 pass, 21 expected PG skips, zero fail/TODO | `full-sqlite.log` |
| `CHROME node --test --test-concurrency=1 test/browser/*.browser.test.js` (initial) | 39: 38 pass, 1 cancelled during host sleep | `browser.log` |
| same browser command, awake rerun before roster fix | 39/39 | `browser-rerun.log` |
| `PG npm run test:archive` | 17/17, no skip/TODO; local fixture cleanup confirmed | `archive.log` |
| `npm run test:docker` | 25/25, no skip/TODO; includes real PG16 Compose rehearsal | `docker.log` |
| `PG npm run test:eval -- --replay` | 36 clinical cases, capture/safety 100% | `clinical-replay.log` |
| `npm run test:eval -- --suite rx --replay` | 24 Rx cases, all metrics pass | `rx-replay.log` |
| `node scripts/audit-gate.js` | PASS | `audit-gate.log` |
| `for run in {1..30}; do echo "RUN $run"; PG node --test test/stale-proposal-integration.test.js || exit $?; done` | all 30 runs × 17 = 510 tests pass, no skips/TODO | `stale-postgres-stability.log` |
| `for run in {1..30}; do echo "RUN $run"; env -u VET_PG_TEST_URL node --test test/stale-proposal-integration.test.js || exit $?; done` | all 30 runs × 9 = 270 tests pass; one PG guard skip/run | `stale-sqlite-stability.log` |

Post-`fbeb66f` results (before adding the independent pagination regression):

| Command | Result | Log |
| --- | --- | --- |
| `CHROME node --test --test-concurrency=1 test/browser/*.browser.test.js` | 42/42, no skip/TODO; independent reset regression and both owner tests pass | `browser-final.log` |
| `PG npm test -- --test-concurrency=2` | 1273/1273, no skip/TODO | `full-postgres-final.log` |
| `env -u VET_PG_TEST_URL npm test -- --test-concurrency=2` | 1214: 1193 pass, 21 expected PG skips, zero fail/TODO | `full-sqlite-final.log` |

### Independent finding fixed: roster pagination

P2 #138 AC2: the admin endpoint uses `sendPage` (100 rows, `X-Next-Offset`), but the new roster UI consumes only the
first response JSON. Entries beyond row 100 are silently inaccessible for editing or deactivation. New independent
browser test "the roster follows advertised API pages so administrators can manage entries after row 100" supplies
105 synthetic rows with the real pagination headers and tries to edit `vet-104`. On `fbeb66f`, the browser renders
100 rows and no last-row editor. `CHROME node --test test/browser/roster-independent.browser.test.js` → 2 tests,
1 pass (reset), 1 fail (pagination); [RED log](evidence/roster-paging-red.log). Escalated in `msg_7bfe80eff17c` for an
owner RED/GREEN fix using the existing `collectPages` contract and fail-closed incomplete-page behavior.
`7028446b199c17daae0c71b05ce8993758a8b8b2` now loads all pages before rendering and clears the previous rows on failure.
The owner added six browser cases for 105 rows (edit AND deactivate), page error, malformed page, bad offset,
short advertised total and non-admin 403. The independent 105-row test also passes on this combined tree. The reset
fixture was updated only to serve the newly imported `paging.js` asset. Final combined gate results are below.

### Final combined tree (`7028446` included)

Production merge commit: `8d5a7361597020f202bc6546137be5ece1b5f189`. The subsequent validation commit adds only
independent tests, this validation/evidence, story converge links, the spec wording correction described above,
and authorized whitespace cleanup. No additional production behavior changes follow this merge.

| Exact command (same environment assignments as above) | Result | Log |
| --- | --- | --- |
| `CHROME node --test --test-concurrency=1 test/browser/*.browser.test.js` | 49/49, no skip/TODO, including all eight owner roster tests and both independent UI regressions | `browser-pagination-final.log` |
| `PG npm test -- --test-concurrency=2` | 1273/1273, no skip/TODO | `full-postgres-pagination-final.log` |
| `env -u VET_PG_TEST_URL npm test -- --test-concurrency=2` | 1214: 1193 pass, 21 expected PG skips, zero fail/TODO | `full-sqlite-pagination-final.log` |
| Integrated focused command from the table above, unchanged | 384/384, no skip/TODO | `integrated-pagination-final.log` |
| `git diff --cached --check` and `git diff --check origin/main` | exit 0 after whitespace-only cleanup | `diff-check.log` (empty on success) |

Docker, local archive provider, audit and replay gates above cover unchanged implementation paths; the two later
production changes only affect `public/roster.js`. Exact-head GitHub CI reruns its Node/PostgreSQL, Docker, audit and
replay jobs on the published review branch. No CI or issue completion is claimed before that run passes.
Source ancestry, exact source SHAs and identical original plan blob IDs are captured in `evidence/provenance.json`
and `source-heads.log`; version output is in `environment.log`. Synthetic local PostgreSQL is removed after validation.

The stale-proposal change is test-only. Its helper accepts the deliberately digit-containing UUID fixture while
rejecting six injected leaks, checks identifier and timestamp shapes and closed metadata/envelope structure, and
does not exempt arbitrary leaf values. These independent 60 repeats showed no redaction flake.

### Interrupted-run diagnosis and reruns

The initial full and browser runs overlapped macOS Sleep at **07:00:57 EST** due to **Dark Wake Thermal Emergency**,
lasting **906 seconds**, then DarkWake at 07:16:03. See [power evidence](evidence/sleep-wake-summary.log).
The evidence was extracted with `pmset -g log`, retaining only the dated Sleep/DarkWake/Wake event records.
Affected tests measured ~899–919 seconds despite 5/30/60/180-second deadlines, while awake full runs take about a
minute. This invalidated deadlines and OIDC challenge expiry, rather than indicating a consistent assertion failure.
Initial output is retained, including the 401-vs-302, MCP timeout, open-race storage failure and cancelled tests.
No timeout increased and no assertion was relaxed.

Rerun commands:
- `PG node --test --test-concurrency=2 test/eval-diagnostics.test.js test/eval.test.js test/mcp-prescription-approval-e2e.test.js test/open-race.test.js test/postgres-authority.test.js test/prescriber-approval.test.js`
  → 65/65 (`interrupted-rerun.log`). Node ignored the three nonexistent filename selectors; the 65 tests are the
  actual open-race, PostgreSQL contract and prescriber files. This command is recorded accurately, not credited with
  E2E coverage it did not run.
- Corrected selectors: `PG node --test --test-concurrency=2 test/eval-diagnostics-e2e.test.js test/eval-replay.test.js test/mcp-approval.test.js`
  → 40/40 (`interrupted-e2e-rerun.log`). Together these rerun EVERY affected file.
- Whole Node and whole browser reruns passed as tabulated above.

Expected limitations: SQLite-only runs intentionally skip PostgreSQL guards (21 with the two new grant tests).
PostgreSQL-enabled and browser/Docker/archive runs have zero skips. #131's former TODO is now executed, zero TODO
throughout. On macOS Bash 3, `workflows.test.js` emits its existing diagnostic that one configured-case shell
assertion needs Bash 4; it still exercises the negative cases, and Linux exact-head CI provides Bash 4+ coverage.
These are stated explicitly rather than hidden as a universal platform claim.
