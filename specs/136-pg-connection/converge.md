# Converge: #136 DB-03 connection, configuration and deployment

| AC | Result | Evidence |
|---|---|---|
| AC1 settings | Met. `lib/storage/config.js` validates all six K4 settings with the K1 rules and messages. Invalid values stop startup (also on SQLite, for the integer and TLS settings). Documented in `.env.example` and the README env table. | unit 1–6, e2e "invalid storage settings" |
| AC2 TLS | Met. `require` or `verify-full` is required with `VET_CLINIC_ID` on PostgreSQL. With `VET_PG_SSL` set, `ssl*` URL options are refused (the driver would let them override the pool setting). | unit 5, e2e |
| AC3 selection | Met. SQLite selects no authority: `createStore` keeps its default SQLite authority, file and readiness body unchanged. PostgreSQL gets one lazily built pool and the K2 authority. The web app and MCP share `configuredAuthority()`. | unit 7–8, integration 1–2 |
| AC4 readiness | Met. `/readyz` and `/health` add `database: { status, migrationVersion }` for PostgreSQL only, with 503 when it is not ok, and no host, user, URL or error text. `/livez` never touches storage. | integration 2–3, e2e 1–2, Docker rehearsal |
| AC5 migration job | Met. `npm run db:migrate` runs `migratePostgres` with the configured pool, always drains it, refuses SQLite, and prints only a code on failure. | integration 4, e2e 4, Docker rehearsal (migrate exit 0, rerun idempotent) |
| AC6 Compose | Met. Both Compose files have a `postgres` profile: `postgres:16`, named volume `vet-postgres`, `pg_isready` healthcheck, init script, no host port, and a one-shot `migrate` that the app waits for. The default is unchanged (SQLite, no extra services). | Docker 1–5 |
| AC7 shutdown | Met. After the listener closes (in-flight requests done) and the final snapshot, `store.close()` closes the authority and drains the pool once. | unit 9, e2e 1 (log order), Docker rehearsal (exit 0, `shutdown: complete`) |

## Deviations (all approved by the coordinator)
1. **`lib/agentSession.js` and `agent-home/mcp/server.js`:** one `authority: configuredAuthority()` line each, plus its import.
   The process store is built there, not in `server.js`. `lib/store.js` needed **no** change, because `createStore` already uses
   an injected `authority` in place of the default SQLite one.
2. **`deploy/postgres-init.sh` (new).** `migratePostgres` expects the schema and the app role to exist. The script reads
   `VET_PG_APP_PASSWORD` only from the environment through psql `\getenv`, quotes it with `:'app_password'`, never echoes it
   and is idempotent.
3. **Compose profile with an optional dependency.** The plan wants the default Compose on SQLite. So `postgres` and
   `migrate` sit under the `postgres` profile, and the app's `depends_on.migrate` is `required: false`. Consequences:
   - When `migrate` fails, `up --wait` fails, but Compose still starts the app. The adapter's migration checksum check then
     keeps it at 503 (documented in the runbook).
   - A flattened `docker compose config` file keeps the dangling optional dependency, so the existing Story 2 Docker test
     now drops it (one line in `test/docker/docker.docker.test.js`).
4. **Pool `connectionTimeoutMillis: 5000`** is fixed and not configurable (it is not in K4). It matches the #135 default, so an
   unreachable database fails a checkout instead of hanging requests.
5. **Shutdown via `server.js` only:** the store close runs inside the existing `installShutdown` snapshot callback, so
   `lib/shutdown.js` is unchanged.

## For the coordinator at merge
- **K1:** switch `integerSetting` in `lib/storage/config.js` onto `positiveIntEnv` (same rules and messages).
- **#135 compatibility:** the K2 adapter's `close()` already ends the supplied pool. `endPool` skips a pool that is
  ending or ended, so the pool is drained exactly once either way. #135's `migrationVersion` is a number, which readiness passes through.
- **Rehearsal:** after #135 merges, `npm run test:docker` runs the real PostgreSQL rehearsal. It skips until then. I already ran it
  green against #135's work in progress in a scratch copy (`evidence/docker-rehearsal-with-135.log`).
- The bundled server's TLS uses the image's shared snakeoil certificate: encryption on the Compose network, but no authenticity.
  Production clinics should use `verify-full` with a CA-issued certificate or a managed database (runbook).

## Final results
- `npm test -- --test-concurrency=2`: 1034 tests, 1033 pass, 0 fail, 1 existing todo (includes the 18 new unit, integration and e2e tests).
- `npm run test:eval -- --replay`: 36/36 pass; capture and safety 100%.
- `npm run test:eval -- --suite rx --replay`: 24/24 pass; all metrics passed.
- `npm run test:archive`: 16/16 pass.
- `npm run test:docker`: 24 tests, 23 pass, 0 fail, 1 skipped (the real PostgreSQL rehearsal, which waits for the #135 adapter).
- Real PostgreSQL rehearsal in a scratch copy with #135's work in progress: 5/5 pass (`evidence/docker-rehearsal-with-135.log`).
- No UI change, so there are no browser tests to run.
