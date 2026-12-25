# Spec: DB-03 connection, configuration and deployment (#136)

**Feature:** #133 DB-001 PostgreSQL storage · **Depends on:** DB-02 (#135, adapter interface K2) · **Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-8.md` (#136, K4)

## User story
As a clinic operator, I can switch VetScribe to PostgreSQL with environment settings and Compose, so that the
service runs on a managed or bundled database. A wrong setting stops startup, readiness shows whether the
database is usable, migrations run before the app, and shutdown leaves no open connections.

## Acceptance criteria
- **AC1 Settings (K4).** `lib/storage/config.js` validates `VET_STORAGE` (`sqlite` | `postgres`, default `sqlite`),
  `DATABASE_URL` (required for `postgres`, a `postgres://` or `postgresql://` URL, never logged or echoed),
  `VET_PG_POOL_MAX` (1 to 100, default 10), `VET_PG_STATEMENT_TIMEOUT_MS` (100 to 600000, default 30000),
  `VET_PG_IDLE_TIMEOUT_MS` (1000 to 3600000, default 30000) and `VET_PG_SSL` (`require` | `verify-full` | `disable`).
  Integers follow the #86 (K1) rules and message: `<name> must be an integer from <min> to <max>`. An invalid value stops startup.
  `.env.example` documents every setting.
- **AC2 TLS.** When `VET_CLINIC_ID` is set and `VET_STORAGE=postgres`, `VET_PG_SSL` must be `require` or `verify-full`.
  When `VET_PG_SSL` is set, a `DATABASE_URL` carrying its own `ssl*` query options is refused, so the URL cannot weaken it.
- **AC3 Selection.** `lib/storage/select.js` returns no authority for SQLite (the store keeps its default SQLite
  authority, unchanged) and a PostgreSQL authority (K2, built on a pool with the AC1 settings) for `postgres`.
  The web app (`lib/agentSession.js`) and the MCP server share one process-wide selection.
- **AC4 Readiness.** With PostgreSQL, `/readyz` and `/health` include `database: { status, migrationVersion }` from
  `postgresHealth` and fail (503) when it is not ok. Neither response contains connection details or error text.
  The SQLite response is unchanged. `/livez` never touches the database.
- **AC5 Migration job.** `npm run db:migrate` (`scripts/db-migrate.js`) runs `migratePostgres` once and drains its pool.
  It refuses SQLite and prints only generic failures.
- **AC6 Compose.** `docker-compose.yml` and `docker-compose.deploy.yml` add, under the `postgres` profile, a `postgres:16`
  service with a named volume and a `pg_isready` healthcheck, and a one-shot `migrate` service that the app waits for.
  Without the profile, Compose is unchanged and stays on SQLite. The Docker tests cover this.
- **AC7 Shutdown.** Shutdown closes the store, which drains the pool, after in-flight requests and the final snapshot.

## Out of scope
The adapter itself (#135), data migration and cutover (#141), durable sessions (#139).
