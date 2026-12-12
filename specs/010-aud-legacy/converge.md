# Converge #21

Status: Claude implementation complete and GREEN locally. Codex integration and independent gates are still pending. The issue is NOT closed, nothing is pushed, and no Done is claimed.

## Commits (branch jbaker7989/c3-legacy-history, based on be1e3b3)
- bd6baf3: spec/plan/clarify/checklist with pinned interfaces, plus the 18 new tests. This is the RED commit.
- 39a6a02: full implementation, docs, and the 2 regression expectations updated with justification.
- The next commit holds this converge record and the evidence logs.

## Environment
Node v24.20.0, npm 12.1.0, SQLite 3.53.4 (node:sqlite), Darwin arm64. I ran node directly; `npm ci` was not needed because node_modules was present and package.json/package-lock.json are untouched. I did not run Docker or browser tests (Codex owns those gates).

## Evidence (specs/010-aud-legacy/evidence/)
| Log | Command | Result |
|---|---|---|
| red.log (bd6baf3) | `node --test test/legacy-history-unit.test.js test/legacy-history-integration.test.js test/legacy-history-e2e.test.js` | All 3 files fail for the expected reasons. `ERR_MODULE_NOT_FOUND` for lib/legacyClassification.js and lib/legacyHistoryImport.js. The CLI is missing. The R-3 reproduction fails with `/readyz` `200 !== 503`. |
| green-focused.log | the 3 new files plus cycle1-review, duplicate-identifiers, storage-authority and audit-history-{unit,integration,e2e} | 62 tests, 62 pass, 0 fail, 0 skipped |
| full-node.log (39a6a02) | `node --test test/*.test.js` (what `npm test` runs) | 264 tests, 264 pass, 0 fail, 0 skipped, 0 cancelled. The baseline was 246; this story adds 18. |
| merge-probe-with-24.log | the same full suite on a throwaway merge of 39a6a02 + edefcb9 (#24); `git merge-tree` was clean | 270 tests, 270 pass, 0 fail, 0 skipped. The probe commit fc849740 was never branched or pushed, and its worktree was removed. |

## AC verdicts (the test names are in tasks.md)
- **21-A (inventory, repeatable, no duplicates): met.**
  - Six source classes are inventoried with SHA-256, size, rows and time range.
  - A durable ledger is written in the same transaction as each event.
  - Re-apply, restart, a renamed copy, overlapping exports, an appended source, a real child-process crash after batch 1, and an in-transaction rollback all reconcile with zero duplicate events.
- **21-B (original time, provenance, unknown identity, cutoff, gaps): met.**
  - `timestamp` is the original time, and `importedAt` is kept separately.
  - Imported events carry a closed provenance block.
  - Identity is never inferred. Recorded identity is kept only for cutover-verified sources.
  - The run summary records the cutoff, gaps and uncertainty.
  - All of this is visible through the real authenticated history and export (JSON and CSV).
- **21-C (reconciled counts, no raw sensitive payloads): met.**
  - `accepted + rejected + duplicate = total` holds per source and per run, and both the store and the classifier enforce it.
  - Rejection and duplicate codes come from closed vocabularies.
  - Synthetic phone numbers, emails, addresses, notes, IPs and sessions are asserted absent from events, reports, CLI output and HTTP bodies.
  - Byte, row and line caps refuse before writing. A source that changes mid-run refuses.
- **R-3: resolved by failing readiness and import, with value-free operator guidance (`check-ids`, docs).** No identifier is rewritten and no mapping is applied or claimed as approved.
- **Malformed clinical collections still fail closed:** the unchanged #15 test passes, and a new assertion is in the R-3 integration test.

## Updated legacy expectations (justified)
1. `cycle1-review.test.js` "review #16 e2e: a legacy ID the audit scope cannot name…". Before, it expected the authority to exist with zero success events. Now a non-token ID refuses cutover, so no authority or event exists, and readiness is 503. The 503 body is the storage layer's existing generic text instead of the HTTP layer's. The no-disclosure assertions are unchanged, and the stored-value check is stronger.
2. `duplicate-identifiers.test.js` "#23 unit…". `__proto__` is not audit-referenceable, so it is now refused before the duplicate check, with a different value-free message. Duplicate detection for a prototype-like key keeps its coverage with `constructor`.

## Explicit limitations (source classification limits)
- Pre-#15 change logs recorded only mutations (`reads_not_captured`). Legacy rotation kept two files (`rotation_discarded_older_rows`). Gaps are reported, never filled.
- Activity logs never carry verified identity. Recorded actors are kept only from canonical revisions or retained copies whose hash matches the cutover provenance. That is evidence the row existed at cutover, not a cryptographic signature.
- An `/api/audit/export` JSON document must be supplied as NDJSON (`restore export-events`). A single JSON document counts as one `unsupported_class` row.
- Identical activity rows are told apart by their occurrence index within a source (`ambiguous_identical_rows`). Two sources that overlap only partially and contain repeated identical rows can be under-deduplicated or over-deduplicated, and that is reported as ambiguity.
- A malformed change log at the FIRST cutover still blocks cutover (#15). The documented path is to move it aside, cut over, then pass it with `--change-log`.
- Each run loads every existing event ID into memory, and holds candidates as field-name-only events until apply.
- The OIDC provider in E2E is the repository's local fixture (`test/helpers/oidc-provider.js`), the same one #19 uses. No external IdP was used.

## Remaining gates
Codex integration of #21 with #24 and #18, the full Node/Docker/browser suites on the integrated tree, an independent Claude review, Done/issue updates, and push with SHA verification. No package alias is added (#18 owns the package files). The coordinator may add `npm run legacy-history-import` after agreement.

## Cycle 3 independent Claude review (reopen mapping)

Review: docs/product/02-planning-and-alignment/cycle-3-claude-review.md (base db6a1f8).

| Reopened | Requirement | RED test (now GREEN) | Fix |
|---|---|---|---|
| R21-1 | A1/C1 "dry-run writes nothing", C3/C4 "refuse before any write" | `C3R #21 e2e: inventory, dry-run and apply on a volume that was never cut over ...` and `C3R #21 integration: the import library refuses before opening ...` (pre-fix: `dry-run` created `vetscribe.sqlite`, the authority marker, a `backups/legacy-import-*` copy and an unbound `storage.migrate` event, then reported `CLINIC_UNBOUND`) | `lib/legacyHistoryImport.js` refuses `AUTHORITY_ABSENT` before the store is opened |
| R21-2 | C3 per-source row/byte caps | `C3R #21 integration (real SQLite): canonical legacy revisions over the per-source row cap refuse the run before any write` (pre-fix: the canonical source ignored `maxRows`/`maxBytes`, status ok) | `lib/legacyHistoryImport.js` applies the caps to the canonical source and refuses before any write |

All other #21 ACs re-examined with no defect found (see review). GREEN: `npm test` 287/287, provider 14/14.
