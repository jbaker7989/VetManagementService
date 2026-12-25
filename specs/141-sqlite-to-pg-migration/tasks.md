# Tasks and acceptance mapping: #141 DB-08

- [x] Read the constitution, the round 9 plan (K1 to K5, story #141) and issue #141.
- [x] Write `spec.md` and `plan.md`.
- [x] Write the failing unit, integration and end-to-end tests, run them, and record the output (`evidence/red.log`).
- [x] Implement `lib/storage/tables.js` (K2) and `scripts/migrate-sqlite-to-pg.js`, and add the `package.json` script.
- [x] Runbook cutover and rollback section, and storage-authority registry and tool section.
- [x] Run the required suites with PostgreSQL 16 (`VET_PG_TEST_URL`), then converge.
- [x] Make one local co-authored commit.

| Level | Test | Acceptance |
|---|---|---|
| Unit | Registry lists exactly the SQLite schema's tables; key, order, append-only (matching `APPEND_ONLY_TABLES`) and chain; tables exist in `001-authority.sql`; acks after flags; meta last (`test/migrate-sqlite-to-pg-unit.test.js`) | AC5 |
| Unit | `unknownTables` names unregistered tables and ignores `sqlite_*` | AC4, AC5 |
| Unit | Canonical rows are equal across SQLite and PostgreSQL shapes; a derived column that disagrees is a difference | AC3 |
| Unit | Chain verifiers: audit gap, audit body/column mismatch, agent-message hash break, chain head exposed | AC3 |
| Unit | Meta keys the tool owns, and the schema-version keys | AC2, AC4 |
| Unit | CLI arguments are validated without echoing the URL; `DATABASE_URL` is the default target | AC1 |
| End-to-end (no PostgreSQL) | CLI refuses an unregistered source table before contacting the target (exit 2), value-free, source unchanged | AC1, AC4 |
| Integration | Round trip of a populated store; every port read is identical on PostgreSQL; sequences and chains continue; source bytes unchanged; report value-free (`test/migrate-sqlite-to-pg-integration.test.js`) | AC1, AC3 |
| Integration | Re-run is idempotent: `verified`, nothing copied, target unchanged | AC2 |
| Integration | Tampered target: `records` checksum; `agent_messages` checksum and chain (behind triggers); deleted controlled row gives count and chain head | AC3 |
| Integration | Interrupted run resumes and completes with identical data | AC2 |
| Integration | Resume refuses (`resume`) when an already-copied row changed, and copies nothing more | AC2 |
| Integration | Dry run reports `toCopy` and changes no table, meta key or chain head | AC2 |
| Integration | Refusals: `TARGET_OTHER_CLINIC`, `TARGET_NOT_EMPTY`, `TARGET_SCHEMA_OLDER` (source schema version and missing migrations), `SOURCE_UNKNOWN_TABLE`; nothing is copied | AC4 |
| Integration | Archive verify failure, and an archive ahead of the target, fail the run; passing gives `ok`; absent gives `skipped`; clinic binding reported | AC3 |
| End-to-end | `npm run migrate:sqlite-to-pg` as the app role: dry run writes nothing; migrate (exit 0); re-run `verified`; the app store on PostgreSQL serves the clinic; a deleted target row gives exit 3 naming `records`/`count`; no password, URL or values in output (`test/migrate-sqlite-to-pg-e2e.test.js`) | AC1 to AC3 |
| Existing | `test/runbook.test.js`: the documented `npm run` scripts and paths exist | AC6 |

## Failing-first evidence

The tests were written before any implementation and run with `VET_PG_TEST_URL` set (`evidence/red.log`):

```
✖ end-to-end: npm run migrate:sqlite-to-pg moves a clinic to PostgreSQL, ... (missing npm script: exit 1 !== 0)
✖ test/migrate-sqlite-to-pg-integration.test.js  Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'scripts/migrate-sqlite-to-pg.js'
✖ test/migrate-sqlite-to-pg-unit.test.js         Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'lib/storage/tables.js'
ℹ tests 3  ℹ pass 0  ℹ fail 3
```

The first implementation run then failed 3 of 16 tests. A read-only open of a WAL database leaves an empty `-wal` file, so the source digest changed from "absent" to the empty hash, although the main file stayed byte-identical. The fixture now treats an empty WAL as absent (see converge). Green run: `evidence/green.log` (16 of 16).
