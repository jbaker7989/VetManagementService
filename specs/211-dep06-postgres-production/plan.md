# Plan: #211 DEP-06

## Design

One policy, two enforcement points, both before any SQLite file is opened.

1. `lib/storage/config.js` (storage parsing owner)
   - `PRODUCTION_SQLITE_REFUSED`: stable, value-free text naming `VET_STORAGE`, `npm run migrate:sqlite-to-pg`,
     `DATABASE_URL` and the runbook section.
   - `productionStorageProblems(env)`: `[]` for a valid PostgreSQL configuration; otherwise
     `{ variable, message }` items. A non-`postgres` value gives the refusal; a `postgres` value whose settings fail
     `readStorageConfig()` gives that function's existing value-free message.
   - `assertStoragePolicy(env, mode)`: throws an exposed `PRODUCTION_STORAGE_REFUSED` error in production.
2. `lib/startupChecks.js` (operating mode owner): `assertOperatingMode(env, { storage })`. With `storage: true` the
   production refusal lists staff-identity and storage problems in one message. The default is unchanged.
3. `lib/startupGuard.js` and `server.js start()`: call `assertOperatingMode(process.env, { storage: true })`. The guard
   is the first import of `server.js`, before `lib/agentSession.js` builds the process store.
4. `lib/storage/select.js` `configuredAuthority(env)`: `assertStoragePolicy(env, operatingMode(env, { fallback:
   "development" }))` before selection. This covers the MCP server and the operator CLIs, whose store is built from it.
5. `agent-home/mcp/server.js`: report the refusal as one `vet-clinic-mcp: refusing to start:` line and exit 1
   (same style as the existing identity refusal), instead of an uncaught stack.
6. `docker-compose.deploy.yml`: the `sqlite` default stays (coordinator decision, clarify 4); its comment says production
   refuses it. `docker-compose.yml` unchanged.
7. Docs: README configuration table, `.env.example`, production runbook (PostgreSQL section, cutover step 6 and
   rollback), `docs/devops/storage-authority.md`, deprecation entry 6.

## Startup import overlap with #191

#191 owns HTTP header wiring in `server.js`. This change touches only `lib/startupGuard.js` (one argument) and the one
`assertOperatingMode` call in `start()`. No import is added to `server.js`.

## Test updates

Existing tests that started the MCP server in production on SQLite (`test/production-mode-integration.test.js`,
`test/mcp-direct-writes-removed.test.js`) test write refusals that #208 made mode-independent. Their production rows
now assert the storage refusal (nothing written) and the development and no-mode rows keep the write-refusal
coverage.
