# Converge: #211 DEP-06 SQLite restricted to development and single-node evaluation

Base `04b5977` · branch `r13-211` · Node v24.20.0 · PostgreSQL 16 (the coordinator's shared service for `npm test`,
plus a disposable TLS `postgres:16` container for the production e2e) · Docker (local daemon).

| AC | Result | Tests |
|---|---|---|
| AC1 production refuses SQLite | Met. `productionStorageProblems()` / `assertStoragePolicy()` in `lib/storage/config.js` refuse unset, blank, `sqlite` and malformed `VET_STORAGE` in production with the stable `PRODUCTION_SQLITE_REFUSED` text. The text names `npm run migrate:sqlite-to-pg` and prints no value. Mode comes from `operatingMode`; a `postgres` value is validated by `readStorageConfig`. The `node server.js` guard (first import) and `start()` list it with the staff-identity problems in one line. `configuredAuthority()` applies it before any authority exists. That covers the MCP server (one-line refusal, exit 1) and the restore, catalog, archive and eval-record CLIs. A refused start leaves the data directory byte-identical. | unit ×11; integration: selector, MCP, restore, migration tool, deploy Compose; e2e: explicit and implicit SQLite refused |
| AC2 non-production SQLite kept; PostgreSQL starts | Met. Development, no-mode CLIs, tests (injected stores) and eval runs (`VET_MODE=development`) keep SQLite. Valid production PostgreSQL passes the policy and `node server.js` becomes ready on PostgreSQL 16 with TLS. Development Compose and the deploy Compose default are unchanged (`sqlite`), so development-mode deploys keep SQLite. README, `.env.example`, production runbook, storage-authority doc and deprecation entry 6 describe the behavior. | unit ×3; integration: selector development/no-mode/postgres, Compose; e2e: development runs, production PostgreSQL ready; Docker tiers unchanged |

## Decisions and deviations

- **Deploy Compose default stays `sqlite` (coordinator decision).** My first draft defaulted `docker-compose.deploy.yml`
  to `postgres`. The coordinator pointed out that this changes explicitly development-mode staging and dev deploys. I
  reverted it. Production now refuses the implicit choice at runtime, and the runbook requires `VET_STORAGE=postgres`
  explicitly. The runbook also notes `COMPOSE_PROFILES=postgres` in `.env` for the bundled service, because the deploy
  job's `up` names no profile. I verified that Compose reads it from `--env-file`.
- **No-mode CLIs count as development (clarify 2).** `configuredAuthority()` uses `operatingMode(env, { fallback:
  "development" })`. `server.js` already requires an explicit mode, and the image's `VET_MODE=production` covers every
  container entry point. A bare-metal MCP or CLI process without `VET_MODE` is not refused. Reviewers should confirm
  this is acceptable.
- **`createApp()` unchanged (clarify 3).** `productionProblems()` and the default `assertOperatingMode()` stay
  storage-free. Only `{ storage: true }` (the guard and `start()`) adds the policy, so #190's tests and in-process
  production apps with injected stores are unchanged.
- **Rollback.** Changing `VET_STORAGE` back to `sqlite` is no longer a rollback in production. The runbook now says to
  redeploy the pre-#211 release tag.
- **Existing tests.** The production rows of `test/production-mode-integration.test.js` (3) and
  `test/mcp-direct-writes-removed.test.js` (2) started the MCP server in production on SQLite. They now assert the
  storage refusal with nothing written. The development and no-mode rows keep #208's write-refusal coverage.
- **Shared files.** `server.js`: one argument at the `start()` check. No import was added, so there is no overlap with
  #191's header wiring. `lib/startupGuard.js`: one argument. No transaction or pool lifecycle code changed (#234).

## Findings (not changed here)

1. `scripts/export.js` builds an SQLite store without `configuredAuthority()`. It ignores `VET_STORAGE`, so after
   cutover it can export stale SQLite data (coordinator-confirmed, GitHub #238). The runbook export lines were not
   edited by this story.
2. `scripts/smoke-prescription.js` and `scripts/legacy-history-import.js` have the same pattern. In production they open
   or create a local SQLite authority instead of the configured PostgreSQL. The runbook cutover step 7 runs the smoke
   script (`--config-only` in production); check whether that mode opens a store.
3. `.github/workflows/deploy.yml` checks the resolved `VET_MODE` but not `VET_STORAGE`. A production deploy without
   `VET_STORAGE=postgres` passes the settings step and then fails `up --wait`, because the app refuses to start. The
   deploy job's revert path handles that. An earlier settings check would fail faster.
4. The shared PostgreSQL test service has no TLS. Production with `VET_CLINIC_ID` requires `VET_PG_SSL=require`, so a
   production-mode readiness test cannot use it. The e2e starts a disposable TLS `postgres:16` and skips without Docker.

## Test results

RED (`evidence/red.log`, implementation unchanged):
- unit and integration: the modules fail to load (`PRODUCTION_SQLITE_REFUSED` export missing).
- e2e: both AC1 cases fail. On the base, production on SQLite starts and listens until it is killed. The two AC2
  regressions pass by design.

GREEN (`evidence/green.log`):
- unit 13/13, integration 6/6, e2e 4/4.
- #190/#208 production and MCP suites: all pass.
- `npm test` with PostgreSQL 16: 1639/1639 pass, 0 skipped.
- Docker `production-mode` + `postgres` tiers 8/8 (including the Compose PostgreSQL rehearsal); `pipeline` tier 3/3.
- `git diff --check` is clean.

Not run here (Codex owns the integrated suites): `test:browser`, `test:archive`, the eval replays, and the remaining
Docker tiers (`docker.docker`, `ha10-providers`, which run in development mode).
