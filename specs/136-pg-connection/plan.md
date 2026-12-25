# Plan: #136

## Design
- **`lib/storage/config.js`** (new): `readStorageConfig(env)` returns a frozen config. Its `databaseUrl` is
  non-enumerable and `toJSON`/inspect show only `storage`, so a logged config never shows the URL. `pgPoolOptions(config)`
  maps the settings to `pg.Pool` options (`max`, `statement_timeout`, `idleTimeoutMillis`, `ssl`):
  `require` → `{ rejectUnauthorized: false }`, `verify-full` → `{ rejectUnauthorized: true }`, `disable` → `false`.
  Integer parsing follows K1 locally; the coordinator switches it onto `positiveIntEnv` after #86 merges.
- **`lib/storage/select.js`** (new): `selectAuthority(config, loaders)` returns `undefined` for SQLite and, for
  PostgreSQL, a lazy port wrapper. The first operation imports `pg` and `./postgresAuthority.js` (K2), builds one pool and
  calls `createPostgresAuthority({ pool, schema })`. Lazy loading keeps SQLite deployments from loading `pg`, and lets
  this branch build before #135 lands. The wrapper adds `health()` (sanitised `postgresHealth`) and a `close()` that closes the
  authority and then ends the pool once. `configuredAuthority()` memoises the process-wide selection.
  `databaseReadiness(authority)` returns `null` for SQLite or `{ status, migrationVersion }`.
- **`lib/agentSession.js`, `agent-home/mcp/server.js`:** one `authority: configuredAuthority()` line each (coordinator-approved).
- **`server.js`:** `createApp({ databaseHealth })`, which defaults to the configured authority only for the process store.
  Readiness adds the `database` field for PostgreSQL. In `start()`, the shutdown callback runs the final snapshot, then `store.close()`.
- **`scripts/db-migrate.js`** (new) + `npm run db:migrate`.
- **Compose:** `postgres` and `migrate` sit under profile `postgres`. The app's `depends_on.migrate` is
  `required: false`, so the default stack is unchanged. The bundled server uses the image's snakeoil certificate with
  `ssl=on`, so `VET_PG_SSL=require` works. `deploy/postgres-init.sh` (new, approved) creates the schema and the
  `vetscribe_app` login role from `VET_PG_APP_PASSWORD` via `\getenv`, never in argv or logs.
- **No `lib/store.js` change:** `createStore` already uses an injected `authority` in place of the default.

## Tests (TDD)
| Level | File | AC |
|---|---|---|
| Unit | `test/storage-config-unit.test.js` | AC1, AC2, AC3, AC7 |
| Integration | `test/storage-selection-integration.test.js` | AC3, AC4, AC5 |
| End-to-end | `test/storage-postgres-e2e.test.js` (real `server.js` and `db-migrate.js` processes; `pg` and the adapter are replaced through a module hook by a fake pool over a real SQLite authority) | AC1, AC4, AC5, AC7 |
| Docker | `test/docker/postgres.docker.test.js` (Compose config for both files; a full PostgreSQL rehearsal once the #135 adapter is present) | AC6, AC4, AC7 |
