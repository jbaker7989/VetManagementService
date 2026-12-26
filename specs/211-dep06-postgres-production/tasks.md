# Tasks: #211 DEP-06

- [x] T1 Spec, clarify, plan from the issue and the round 13 plan.
- [x] T2 RED unit `test/production-storage-unit.test.js` (AC1, AC2).
- [x] T3 RED integration `test/production-storage-integration.test.js` (AC1, AC2).
- [x] T4 RED e2e `test/production-storage-e2e.test.js` (AC1, AC2). All three saved to `evidence/red.log`.
- [x] T5 `lib/storage/config.js`: `PRODUCTION_SQLITE_REFUSED`, `productionStorageProblems`, `assertStoragePolicy`.
- [x] T6 `lib/startupChecks.js`: `assertOperatingMode(env, { storage })`; `lib/startupGuard.js` and `server.js start()` opt in.
- [x] T7 `lib/storage/select.js` `configuredAuthority`: policy before selection (MCP server, restore, catalog, archive,
      eval-record).
- [x] T8 `agent-home/mcp/server.js`: one-line refusal, exit 1.
- [x] T9 `docker-compose.deploy.yml` comment (the `sqlite` default stays, coordinator decision).
- [x] T10 Existing tests: production rows of `test/production-mode-integration.test.js` and
      `test/mcp-direct-writes-removed.test.js` assert the MCP storage refusal.
- [x] T11 Docs: README, `.env.example`, production runbook, `docs/devops/storage-authority.md`, deprecation entry 6.
- [x] T12 GREEN: the new tests, the related regressions, `npm test` with PostgreSQL 16, and the Docker tiers for
      production mode and PostgreSQL Compose. Saved to `evidence/green.log`. Converge.

## Test to acceptance-criterion map

| Level | Test | AC |
|---|---|---|
| Unit | refusal text is stable, names the migration tool, carries no value | AC1 |
| Unit | production refuses unset, blank, whitespace, sqlite, sqlite+URL, malformed, wrong case (×7) | AC1 |
| Unit | storage and identity problems in one refusal | AC1 |
| Unit | production postgres with invalid settings: existing value-free message | AC1 |
| Unit | valid production PostgreSQL has no problems | AC2 |
| Unit | development keeps the SQLite default and every explicit choice | AC2 |
| Unit | #190's contract unchanged without the storage option | AC2 |
| Integration | selector refuses SQLite in production (fresh process), data directory untouched | AC1 |
| Integration | selector keeps SQLite for development and no mode; lazily selects PostgreSQL in production | AC2 |
| Integration | real MCP server refuses SQLite in production, one line, nothing written | AC1 |
| Integration | real restore CLI refuses SQLite in production, volume untouched | AC1 |
| Integration | the migration tool still runs in production mode | AC1 |
| Integration | deploy Compose: refused in production until it selects PostgreSQL; development keeps SQLite | AC1, AC2 |
| E2E | `node server.js` production + explicit SQLite + valid staff identity: refused, untouched | AC1 |
| E2E | `node server.js` production + implicit SQLite default: refused, untouched | AC1 |
| E2E | `node server.js` development on SQLite runs | AC2 |
| E2E | `node server.js` production on PostgreSQL 16 (TLS) becomes ready, no SQLite file | AC2 |

## Checklist (Spec Kit checklist)

- [x] Every AC has at least one unit, integration and e2e test.
- [x] Refusal happens before any SQLite file is opened or created (data-directory snapshots in integration and e2e).
- [x] Messages are value-free: no URL, password, host or setting value (asserted at every level).
- [x] The existing parsers are reused: `operatingMode` and `readStorageConfig`. Nothing parses `VET_MODE` or
      `VET_STORAGE` a second time.
- [x] Development, tests and evaluation runs keep SQLite. `lib/eval/runner.js` sets `VET_MODE=development`, and test
      helpers inject stores.
- [x] The tool the message names (`migrate:sqlite-to-pg`) and `db:migrate` still run in production mode.
- [x] No transaction or connection lifecycle edits (#234). No header wiring (#191). `server.js` changes one argument.
- [x] Synthetic data only. The shared PostgreSQL URL is not written to any file. The disposable container's password
      is generated per run.

## Analyze (Spec Kit analyze)

- Spec, plan and tasks agree on two enforcement points and on the deploy Compose decision (clarify 4). The plan's
  first draft defaulted the deploy file to `postgres`. That was replaced after coordinator review, and the spec, plan,
  tests and docs were updated together.
- Coverage gap, recorded as a finding: `scripts/export.js`, `scripts/smoke-prescription.js` and
  `scripts/legacy-history-import.js` build an SQLite store without the shared selection, so they neither honour
  `VET_STORAGE` nor this policy. `export` is tracked as #238.
- Risk: a separately launched MCP or CLI process without `VET_MODE` counts as development for storage (clarify 2).
  The image sets `VET_MODE=production`, so container entry points are covered.
