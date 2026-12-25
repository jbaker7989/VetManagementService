# Tasks and acceptance mapping (#142)

## Setup and Spec Kit gates
- [x] T1 Read `AGENTS.md`, the constitution, issues #142, #133, #53, and current main (1b0ab46). #135 and #140 are CLOSED.
- [x] T2 Copy the batch plan to `docs/product/02-planning-and-alignment/plan-issues-138-142-131.md` (identical).
- [x] T3 Specify: `spec.md` (AC1–AC7) and `plan.md`.
- [x] T4 Clarify: decisions 1–5 in `spec.md`. Nothing is left for the coordinator: role creation stays an operator step,
      and no shared registry or package script change is needed.
- [x] T5 Checklist and analyze (below).

## RED (tests first, each run and failing before implementation)
- [x] T6 Unit `test/archive-reader-unit.test.js` (AC2, AC4, AC6, AC7).
- [x] T7 Integration `test/archive-reader-integration.test.js` on PostgreSQL 16 (AC1, AC3, AC4, AC5).
- [x] T8 E2E `test/archive-reader-e2e.test.js` through `scripts/archive.js` (AC1, AC4, AC5, AC7).
- [x] T9 Provider E2E `test/archive/archive-reader-pg.archive.test.js` (AC1, AC2), `npm run test:archive`.
- [x] T10 Extend the #53 grep guard in `test/retention-integration.test.js` to SQL migrations (AC6).
- [x] T11 Record the RED runs in `evidence/red.log`.

## GREEN
- [x] T12 Inventory and `retentionProblems` in `lib/storage/retainedTables.js` (AC2, AC6).
- [x] T13 `lib/storage/archiveReaderGrants.js` and the `migratePostgres` call (AC3).
- [x] T14 `lib/archive/archiveReader.js`, new codes in `lib/archive/errors.js` (AC1, AC4, AC7).
- [x] T15 `scripts/archive.js` wiring and exit mapping (AC1, AC4).
- [x] T16 Runbooks: `docs/devops/archive-runbook.md`, `docs/devops/storage-authority.md`.
- [x] T17 Focused and full suites with PostgreSQL; `evidence/green.log`; `converge.md`.

## Test map
| Level | Test | AC |
|---|---|---|
| Unit | `test/archive-reader-unit.test.js` | AC2, AC4, AC6, AC7 |
| Integration | `test/archive-reader-integration.test.js` | AC1, AC3, AC4, AC5 |
| End-to-end | `test/archive-reader-e2e.test.js` | AC1, AC4, AC5, AC7 |
| End-to-end (provider) | `test/archive/archive-reader-pg.archive.test.js` | AC1, AC2 |
| Guard (extended) | `test/retention-integration.test.js` grep guard | AC6 |

## Checklist (requirements quality)
- [x] Every AC is testable and mapped to at least one new test.
- [x] Actors are named: migrator (owns schema, runs grants), app (read/write, no UPDATE/DELETE on append-only), archive
      reader (SELECT on the allowlist), operator (creates roles and passwords).
- [x] Error contract: each refusal has a stable code and exit code; no values, URLs or driver text.
- [x] Tenant scope: wrong clinic and a second schema are covered.
- [x] Failure modes: missing URL, missing role, revoked grant, extra grant, privileged identity, wrong schema, dropped
      column, no rows, query failure, migration replay, concurrent readers.
- [x] Rollback: grants run in the migration transaction; a failed reader grant rolls the whole migration back.
- [x] Five-year policy unchanged (unit asserts exact values).

## Analyze (consistency)
- **Spec ↔ issue.** The issue asks for the reader role "through the port's read API": the reader reads rows only through
  `authority.read` and the existing tx operations; the catalog preflight is a separate check, not a data read.
- **Spec ↔ feature design.** Design decision 6 says "read-only on the retained tables and audit": `audit_events` is in the
  allowlist. `meta` and `schema_migrations` are added because `ready()` and the clinic check need them (spec clarify 5).
- **Plan ↔ batch plan §5.** Step 3 "any required migration": none is required (clarify 1); replay coverage is the
  idempotent runner. Step 5 "cannot bypass clinic scope": binding check plus a second schema. Step 6 runbooks: T16.
  "SQL injection-shaped identifiers": `ident()` validation of role/schema names (unit + integration).
- **Ownership.** No #138 roster/catalog or #131 restore/store file is touched. Shared touches are listed in `plan.md`.
- **Gap found and resolved.** `createAuthorityRetainedSource.close()` is synchronous and the CLI does not await it; the
  reader source's `close()` returns a promise and the CLI awaits it so the reader pool is drained.
