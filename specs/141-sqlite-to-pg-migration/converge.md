# Converge: #141 DB-08

| Criterion | Status | Evidence |
|---|---|---|
| AC1: `npm run migrate:sqlite-to-pg -- --from … --to … [--dry-run]`. The source is read-only. Every registry table is copied in key order, with ids, sequences, timestamps, revisions and hash values exact | Met | Integration round trip: every port read is deep-equal on PostgreSQL, and audit sequences and the agent-message chain continue after cutover. The source digest is unchanged. The e2e test runs it through npm as the app role |
| AC2: resumable and idempotent; dry run writes nothing | Met | Integration: interrupted then resumed; a changed copied row gives `resume`; the re-run reports `verified` with the target unchanged; the dry-run snapshot is unchanged. The e2e test covers dry run and re-verify |
| AC3: counts, SHA-256, chains, clinic binding, optional archive verify, value-free report | Met | Integration tamper test (checksum, count, chain, chain head), the archive test (verify failed, ahead of target, ok, skipped), and the e2e exit-3 report. Reports are asserted free of values, the URL and the password |
| AC4: refusals for an unknown table, another clinic, and an older target schema | Met | Integration refusals: `SOURCE_UNKNOWN_TABLE`, `TARGET_OTHER_CLINIC`, `TARGET_NOT_EMPTY`, and `TARGET_SCHEMA_OLDER` for both causes. The unit-file e2e test refuses before contacting the target |
| AC5: K2 registry `lib/storage/tables.js` | Met | Unit registry test against the live SQLite schema, `APPEND_ONLY_TABLES` and `001-authority.sql` |
| AC6: cutover runbook with rollback | Met | `docs/devops/production-runbook.md` "Cutover" section; `test/runbook.test.js` passes (scripts and paths exist) |

## Suites (PostgreSQL 16 in Docker, `VET_PG_TEST_URL` set)
- `npm test` (`--test-concurrency=2`): 1107 tests, 1106 passed, 0 failed, 0 skipped, 1 todo. The todo is the pre-existing #131 follow-up.
- `npm run test:eval -- --replay`: PASS, 36 cases (capture 100%, safety 100%).
- `npm run test:eval -- --suite rx --replay`: PASS, 24 cases.
- `npm run test:archive`: 16 of 16. `npm run test:docker`: 25 of 25.
- New tests: 16 of 16 (`evidence/green.log`).

## Deviations
- **Audit chain.** The authority stores no per-row hash for audit events. "Full verification of the audit hash chain" is implemented as three checks:
  - contiguous sequences from 1
  - each event body agrees with its columns
  - the per-table SHA-256 matches the source

  Agent messages and controlled substances are re-hashed row by row, and `chain_heads` must equal the last hash.
- **Non-empty target of the same clinic** is refused too (`TARGET_NOT_EMPTY`). The plan names only another clinic, but merging two histories cannot be verified. A target holding only the same clinic binding is accepted.
- **`DATABASE_URL` fallback.** `--to` may be omitted, so the password stays out of `ps` and shell history. The plan's form still works.
- **Read-only source side files.** Opening a WAL database read-only can create an empty `-wal` file and an `-shm` index. The main file is byte-identical and the database content never changes. The test digest treats an empty WAL as absent, and this is documented in `storage-authority.md`.
- **Re-runs after completion only verify.** They never copy rows the source gained afterwards; the runbook requires the service to be stopped.
- **No dotenv loading** in the CLI. It never reads `.env`, so the operator exports `DATABASE_URL`.

## Left for integration (plan step 2)
- Add #140's and #139's tables (`snapshots`, `archive_checkpoints`, `alerts`, `oidc_states`, `staff_sessions`, …) to `lib/storage/tables.js`, with copy and verify tests. Until then the tool refuses a source holding them (`SOURCE_UNKNOWN_TABLE`). That is the K2 guard working as intended.
- The `--archive-config` path runs `scripts/archive.js verify` as a child process. It is unit-tested through an injected verifier; no live archive run was made against a migrated store.
