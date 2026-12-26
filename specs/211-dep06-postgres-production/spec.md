# Spec: #211 DEP-06 SQLite restricted to development and single-node evaluation

Issue: [#211](https://github.com/jbaker7989/VetManagementService/issues/211) · Feature #175 DEP-001 · Depends on #190
(SEC-03a operating mode) and #141 (`npm run migrate:sqlite-to-pg`) · Round 13 plan
(`docs/product/02-planning-and-alignment/plan-dev-round-13.md`, "#211 Require PostgreSQL in production").

As an operator, I want production to run on PostgreSQL only, so that the HA design applies.

## Acceptance criteria

- **AC1 (issue 1, plan AC1).** In production mode, an explicit `VET_STORAGE=sqlite` and the implicit SQLite default
  (unset or blank `VET_STORAGE`) stop startup before local storage is opened, created or changed. The decision uses
  the existing operating-mode parser (`operatingMode`, #190) and the existing storage parser
  (`readStorageConfig`, #136). The message is stable, points to `npm run migrate:sqlite-to-pg`, and never prints a
  connection URL or any other value. The normal production web boot (`node server.js`) and the other production
  entry points that share the storage selection (`configuredAuthority()`: the MCP server and the operator CLIs
  restore, catalog, archive and eval-record) apply the same policy.
- **AC2 (issue 2, plan AC2).** Development, tests and evaluation runs keep the SQLite default, and explicit test
  adapter selection still works. A valid PostgreSQL configuration still starts normally in production. The
  configuration docs and the deprecation entry describe the real behavior. Development Compose and offline test
  fixtures keep working.

## Tests (constitution III)

- **Unit** `test/production-storage-unit.test.js`: unset, blank, explicit SQLite, malformed and valid PostgreSQL
  settings in production and development (AC1, AC2).
- **Integration** `test/production-storage-integration.test.js`: the real startup validation, the real storage selector
  in a fresh process, the real MCP server and restore CLI processes, the migration tool in production mode, and the
  Compose deployment configuration. Rejected startup leaves the data directory untouched (AC1, AC2).
- **End-to-end** `test/production-storage-e2e.test.js`: `node server.js` with production, SQLite and valid staff
  identity refuses; a production PostgreSQL 16 process (disposable TLS container) becomes ready; a development SQLite
  process runs (AC1, AC2).

## Clarifications (Spec Kit clarify)

1. **Which values are refused in production?** Anything that does not select PostgreSQL: unset, blank, `sqlite`, and
   malformed values such as `mysql`. They share one stable message (`PRODUCTION_SQLITE_REFUSED`). A `postgres` value
   with invalid PostgreSQL settings (missing or malformed `DATABASE_URL`, SSL rules) reports the existing value-free
   storage message in the same startup refusal, so every reason is listed at once (#190 style).
2. **How is the mode decided for processes other than `node server.js`?** `server.js` already requires an explicit
   `VET_MODE`. For `configuredAuthority()` a missing `VET_MODE` counts as development, because the operator CLIs never
   required `VET_MODE` and developers run them without it. Every container entry point is production by default,
   because the image sets `ENV VET_MODE=production`. An invalid `VET_MODE` is refused by the existing parser.
3. **Does `createApp()` in production refuse SQLite?** No. `createApp` either receives an injected store (tests and
   embedders own their storage) or uses the process store, whose `configuredAuthority()` call already enforces the
   policy. `productionProblems()` and the default `assertOperatingMode()` stay storage-free so #190's contract and
   tests are unchanged. The startup guard and `start()` opt in with `{ storage: true }`.
4. **Deployment Compose default (coordinator decision).** `docker-compose.deploy.yml` keeps `${VET_STORAGE:-sqlite}`,
   so an explicitly development-mode staging or dev deploy keeps the SQLite default. In production the runtime refuses
   that implicit choice with the migration guidance, and the runbook requires `VET_STORAGE=postgres` explicitly.
5. **Migration tool.** `scripts/migrate-sqlite-to-pg.js` and `scripts/db-migrate.js` do not use `configuredAuthority()`,
   so the tool the message points to keeps working in production mode (asserted by the integration test).
6. **Rollback.** A production rollback to SQLite is no longer a configuration change. Before PostgreSQL has taken
   writes, redeploy the previous release tag (pre-DEP-06) with `VET_STORAGE=sqlite`. The runbook says so.

## Out of scope

- Transaction and connection lifecycle (#234), HTTP header wiring (#191), approval expiry (#232), alert rules (#188).
- `scripts/export.js`, `scripts/smoke-prescription.js` and `scripts/legacy-history-import.js` build an SQLite store
  without `configuredAuthority()` and ignore `VET_STORAGE` today. They do not share the storage policy and are
  reported as a finding instead of being changed here.
