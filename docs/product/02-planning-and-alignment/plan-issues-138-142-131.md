# Development plan: #138, #142, and #131

**Status:** Ready for parallel implementation after baseline reconciliation  
**Selected from:** current GitHub backlog on 2026-12-25  
**Stories:** #138 DB-05 (P1, 8 points) and #142 DB-09 (P1, 3 points)  
**Bug:** #131 recovery species / extra-label safety (P2, 2 points)  
**Parent:** #133 PostgreSQL storage  
**Workflow:** GitHub Spec Kit SDD + RED/GREEN/REFACTOR TDD; Claude implements independently, Codex integrates, executes verification, and reviews edge cases.

## 1. Selection and dependency check

- **#138 DB-05 — Roster and reference data in the database.** Open, P1. Depends on completed #135. Owns veterinarian roster persistence and admin API/UI, one-time roster import, versioned catalog/reference tables, verified idempotent load, and runtime reads from the active database catalog.
- **#142 DB-09 — Retention and archive on PostgreSQL.** Open, P1. Depends on #135 and #140; both are closed. Owns least-privilege archive-reader access and retention protections on the PostgreSQL adapter. The 5-year #53 policy is unchanged.
- **#131 — recovery revert/restore can restore a food-animal species without re-checking extra-label records.** Open, P2. Operator-only recovery path; related to completed #52/#53 and #140. It must use the existing force-prescription approval/audit path and never weaken ordinary write-path checks.

Before editing, each worker must confirm issue state, acceptance criteria, and exact current-main code/spec. Do not assume GitHub issue checkboxes or the parent #133 story list are synchronized. Treat current source and the issue bodies as requirements; report any mismatch before broadening scope.

## 2. Coordination and ownership

Use three isolated Orca worktrees from current `origin/main`, one Claude worker per item, started in parallel. This prevents the dirty planning checkout and shared files from leaking into implementation. Workers must read `AGENTS.md` and `.specify/memory/constitution.md`, then follow the per-item spec/plan/tasks and record clarify, checklist, analyze, and converge results.

| Workstream | Exclusive ownership while parallel | Shared integration watchpoints |
| --- | --- | --- |
| #138 | roster domain/API/UI, catalog/reference persistence and loaders, its migrations, tests, and `specs/138-db-05/` | migration registration and `package.json` scripts; active-version reads in #102/#103/#101 paths |
| #142 | archive-reader role/read API, PostgreSQL grants/migrations, retention guards, archive tests, and `specs/142-db-09/` | migration registration, archive interface, grants from #135/#140, #53 policy/tests |
| #131 | recovery/restore/revert species guard, CLI force-reason handling, targeted tests and recovery runbook, and `specs/131-recovery-species-guard/` | `lib/store.js`, `lib/backups.js`, extra-label domain helpers, recovery CLI; avoid modifying DB adapter/migration files |

Workers do not edit the same file concurrently. If a shared registry or package script is needed, report the exact change and let Codex apply it after the workers finish. No rebase or integration while a worker still writes its branch. Preserve all existing unrelated working-tree changes.

## 3. SDD/TDD gates for every workstream

1. **Clarify:** inspect story, parent feature, related stories, current APIs and data model. Record explicit assumptions and unresolved decisions. No new schema, compatibility or authorization behavior may be inferred silently.
2. **Specify:** create/update `specs/<story>/spec.md`, `plan.md`, and `tasks.md`; map every acceptance criterion to implementation and verification. Include a user-visible/error contract where relevant.
3. **Checklist/analyze:** run Spec Kit checklist and analyze; resolve contradictions, duplicated rules, missing actors, rollback semantics, and test gaps before code.
4. **RED:** add at least three distinct new automated tests per story: unit, integration across a real boundary, and end-to-end through the ordinary API/UI/CLI or process entry point. Run each new test before implementation and retain expected failure evidence.
5. **GREEN/REFACTOR:** implement the smallest complete change; run focused tests after each slice, then refactor with tests green. Add regression cases discovered by adversarial review.
6. **Converge:** map all acceptance criteria to exact tests/evidence and list any intentionally open external/operational condition. Do not mark Done when evidence or acceptance criteria are missing.

The three tests below are minimum named gates; they do not replace boundary, authorization, adversarial, migration, or full-suite coverage.

## 4. #138 — DB-05 roster and reference data

### Design and implementation order

1. Inspect #133 design, #135 PostgreSQL adapter, #136 config/migrations, #137 import behavior, current roster consumers, catalog build outputs and gates #101–#103. Record exact contract and accepted field formats before implementation.
2. Define relational records and constraints for veterinarian identity, name, specialty, staff binding, DEA registration and expiry. Preserve existing IDs/consumers. Avoid storing unneeded DEA data in audit/event/log fields. Hard deletes are rejected at service and database boundary; deactivation is reversible only through authorized audited update.
3. Implement clinic-scoped, role-checked admin API and UI for add/edit/deactivate. Derive clinic and actor from trusted identity. Apply validation on server; never trust client-provided actor, clinic, role, or audit fields. Audit before/after field names, mask DEA registration, and exclude secret/credential content.
4. Implement the one-time `agent-home/veterinarians.json` import with deterministic identity mapping, dry-run/report where the existing migration conventions support it, and a transaction/ledger that makes retries idempotent. Malformed or duplicate rows fail closed with safe diagnostics and no partial import.
5. Load the reviewed catalog artefacts into versioned PostgreSQL tables. Validate manifest hash and artifact completeness before writes. Enforce unique keys/FKs and idempotence by both catalog version and manifest hash. Repeated identical loads are no-ops; conflicting same-version hashes are refused. Activation is one transaction, audited, and leaves the prior active catalog unchanged on failure.
6. Route all runtime catalog, controlled-name, extra-label and exclusion reads through the active database version. Confirm freshness (#102), prescription flags (#103), and automatic refresh gates (#101) all observe the same active version. Preserve local SQLite contract behavior or explicitly document adapter limitations.
7. Add a bounded rollback/recovery path for failed catalog load/activation. Never delete prior version rows while referenced or active. Keep reviewed source artifacts in git per #133; this story does not fetch new FDA/Canadian source data.

### Tests, mapped to acceptance criteria

- **Unit:** `test/veterinarian-roster.test.js` (or repository convention) validates field normalization, DEA masking, required fields, stable IDs, deactivation vs hard-delete rejection, duplicate/invalid entries and role-independent domain invariants.
- **Integration:** PostgreSQL-backed migration/adapter contract test imports a fixture roster and signed/provenance-valid catalog artifact, repeats the load, rejects a changed hash for the same version, activates atomically and verifies runtime reads come only from the active version. Include rollback injection and assert previous active data survives.
- **End-to-end:** authenticated admin session creates/edits/deactivates roster entries through the ordinary UI/API and verifies audit data is tenant-scoped and DEA-masked; then an authorized deployment/catalog-load entry point activates a version and the normal catalog consumer reflects it. Non-admin, cross-clinic, missing/malformed manifest, duplicate identity and failed activation are refused without partial state.
- Add coverage for empty roster, legacy import retry, timestamp/expiry boundaries (exactly expired vs future), unicode/trimmed names, catalog version ordering, stale vs missing active pointer, concurrent activation and UI stale responses.

### Security and failure rules

- Only authenticated administrators may mutate roster/catalog activation; tenant/clinic is server-derived.
- DEA number is visible only to authorized workflow surfaces and is masked in audit, errors, structured logs and telemetry.
- No physical deletion, silent reassignment of an existing veterinarian identity, or ambiguous import overwrite.
- Catalog validation fails before mutation; database transaction failure leaves active-version pointer and prior catalog intact.
- No claiming FDA approval or Canadian applicability beyond source artifacts actually loaded and their provenance.

## 5. #142 — DB-09 retention and archive on PostgreSQL

### Design and implementation order

1. Read #53 retention semantics and completed #135/#140 role, table, archive-port, checkpoint, locking and alert contracts. Inventory every retained table and existing archive-reader call site. Preserve the approved five-year policy exactly.
2. Define a minimal archive-reader interface that uses the storage port’s read API and a dedicated `vetscribe_archive_reader` identity. Do not grant the reader write, DDL, or broad operational access. Do not use the app or migrator identity in reader code.
3. Add PostgreSQL grants and any required migration that permit only the exact retained tables and columns/operations needed for export/verification. Keep append-only table protections and deny UPDATE/DELETE to app and reader roles. Confirm schema ownership remains migrator-only.
4. Keep `RETAINED_TABLES` and retention classification in one authoritative module. Add static/dynamic checks ensuring every retained/audit class is accounted for and that no purge/delete job or archive path removes history. Extend the #53 grep/guard to SQL migrations and new code.
5. Prove the reader can enumerate/read the required history and verify integrity, and cannot mutate, read unrelated patient/session/credential tables, or bypass clinic scope. Ensure query errors do not expose record contents or credentials.
6. Update least-privilege/deployment and archive runbooks with role creation, grants, rotation/revocation and verification steps. Document that this is an application archive-reader capability and does not itself configure provider-side immutable storage or complete the wider #18 archive goal.

### Tests, mapped to acceptance criteria

- **Unit:** retention-policy test asserts exact five-year table/class membership, rejects unknown/unclassified retained tables, and checks no ordinary purge rule is produced.
- **Integration:** PostgreSQL test connects as the actual archive-reader and app roles: reader SELECT succeeds only on allowlisted retained tables; UPDATE/DELETE/INSERT/DDL and reads of unrelated or tenant-protected tables fail. Verify append-only chain rows remain unchanged and required archive read queries work.
- **End-to-end:** run the normal archive export/verify command using the archive-reader identity against seeded synthetic records; verify expected IDs/counts and chain integrity, then attempt denied mutation and assert nonzero exit, safe error output, and unchanged records.
- Include empty database, zero-row classes, missing grant, revoked role, grant drift, migration replay, wrong schema, SQL injection-shaped identifiers, concurrent export, partial query failure and transaction rollback cases.

### Security and failure rules

- Least privilege is database-enforced, not only application-filtered.
- No raw record bodies, credentials or DEA numbers in diagnostics.
- The archive reader is read-only; its process cannot make retention/disposition decisions.
- Missing grants fail closed and are diagnosable without returning protected values.

## 6. #131 — recovery restore/revert species safety bug

### Reproduction and implementation order

1. Convert the existing `test.todo("follow-up: revert of a species change re-checks extra-label records")` into a real RED test first. Reproduce a change that leaves/reverts a food-animal species while a related visit has an extra-label drug without the required withdrawal time. Reproduce for both `npm run restore -- revert <change-id>` and `restore <snapshot-id>`.
2. Inspect `speciesChangeProblem` and the committed #52/#53 checks. Reuse the canonical rule against the exact post-operation patient plus visits; do not implement a second species/AMDUCA policy. Validate every affected visit after building the proposed restored state and before any writes or safety snapshot side effects.
3. Default behavior refuses unsafe revert/restore with a value-free message that names the visit identifier (only, per issue acceptance). Preserve all current data and append no misleading success event. No `--force` by itself.
4. Permit only the existing explicit `--force-prescription --reason "..."` operator path. Validate a trimmed nonempty bounded reason, preserve it in protected revision history, and emit `prescription.force_species` or the agreed existing force action with actor, reason and causation. Require the server stopped if the current runbook mandates it.
5. Make revert and snapshot restore consistent. Preserve snapshot checksum, clinic binding, append-only and transaction behavior. Fail closed if an affected record/visit is missing, malformed, ambiguous, or changed concurrently.
6. Update recovery documentation with exact refusal/override behavior and the audit evidence to verify. Do not weaken normal write paths or permit any automatic forced override.

### Tests, mapped to acceptance criteria

- **Unit:** post-operation safety evaluator tests species change, unaffected/non-food species, valid withdrawal time, missing/invalid time, missing visit and multiple affected visits; errors contain identifiers only.
- **Integration:** storage/recovery test exercises real transactional revert and restore paths with audit/revision history; refusal leaves patient, visits, snapshots, and logs unchanged; forced path records the bounded reason and event exactly once.
- **End-to-end:** spawned restore CLI tests a species-change revert and snapshot restore against a temporary real store, confirms default refusal and clean stdout/stderr, then confirms explicit force+reason succeeds and is queryably audited. Include `--force` without prescription flag, missing/blank/oversized reason, unrelated valid restore, already-food species, and race/state-conflict case.

## 7. Integration, Codex QA and release gates

After all three Claude workers report settled:

1. Inspect each diff and test map against the plan/issue. Confirm branch ancestry, no generated secret/clinical data, no unrelated user files, and no race-prone parallel shared edits. Integrate in order #138, #142, #131; resolve only necessary shared migration/script conflicts and inspect the combined diff.
2. Execute each new unit, integration, and E2E test first. Verify each RED run failed for the expected assertion and each final GREEN run is recorded. If a gap/bug is found, send a precise regression request to the owning Claude worker and re-run affected tests.
3. Run relevant storage contract tests for SQLite and PostgreSQL; focused identity/authorization, catalog refresh, archive, retention, extra-label/recovery, restore CLI, health and Docker tests. Then run the full project suites and `git diff --check`. Do not invent a passing live FDA source check or external archive/provider evidence.
4. Inspect migration order/checksums, database grants as the real roles, transaction rollback points, multi-tenant boundaries, audit redaction, and every data-changing CLI option. Review edge cases in sections 4–6 and compare all acceptance criteria to implementation.
5. Produce Spec Kit `converge.md` and Codex review/evidence with commands, counts, runtime versions, commit SHA, and remaining limitations. User’s project rule requires at least 3 new automated tests per story (9 minimum across this batch).
6. Only after all required tests and evidence pass: update #138, #142, #131 to Done with test/commit/PR references; create a single reviewable integration branch/PR, commit only batch-owned files, push, and verify exact-head CI. Do not merge or deploy absent separate authorization. If any gate remains red or externally blocked, keep that issue open and report the specific blocker.

## 8. Expected deliverables

- This batch plan and one Spec Kit spec/plan/tasks/converge set per issue.
- Three isolated Claude implementation branches with test-first evidence.
- One integrated Codex-validated branch/PR with exact test logs and security/edge-case review.
- GitHub status updates only for stories whose entire completion gate has passed.

