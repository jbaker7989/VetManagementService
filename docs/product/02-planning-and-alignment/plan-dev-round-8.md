# Development plan, round 8 (DB-001 part A): #86, #36, #137, #135, #136

**Date:** 2026-12-25 · **Base:** `r7/integration` at c3f1acf (`main` bc463bd, the round 7 plan and the DB-001 priority change) · **Total:** 20 points
**Epic:** DB-001 PostgreSQL storage (#133), top priority since 2026-12-25

| Order | Issue | Title | Type | Pts | Worker |
|---|---|---|---|---|---|
| 1 | #86 | Bug: negative or zero timing and retention env values are silently accepted | Bug, P2 | 2 | Claude A |
| 2 | #36 | Bug: flaky test: opening while another process is creating the database | Bug | 2 | Claude B |
| 3 | #137 | DB-04: No more JSON copies or marker files | Story, P0 | 3 | Claude C (continues Codex partial work) |
| 4 | #135 | DB-02: PostgreSQL adapter | Story, P0 | 8 | Claude D (continues Codex partial work) |
| 5 | #136 | DB-03: Connection, configuration and deployment | Story, P0 | 5 | Claude E |

**Why these.**
- **The stories.** DB-001 is the top priority. #135 is the gate for every later DB story. #137 needs only existing port operations. #136 wires the adapter into the server, Compose and readiness. With these three merged, the service can run on PostgreSQL.
  - #137 and #135 were started by Codex in round 7 and stopped at the Codex usage limit. Their uncommitted work is still in `r7-137` and `r7-135`. The Claude developers **review that partial work first**, keep what is correct and finish the stories.
- **The bugs.** Epic #133 has no bugs filed against it, so the two most relevant open storage and recovery bugs are taken.
  - **#86:** startup accepts negative or zero storage, backup and recovery intervals, and a negative snapshot interval floods the database with writes. #136 adds more storage settings in the same "refuse at startup" style.
  - **#36:** a flaky test covers the database-open race, which is the same open path #135 and #136 extend.

All five run **in parallel**. Claude merges them in the order above. **#136 builds against the adapter interface in K2** and merges after #135.

## How every worker works (SDD + TDD)
This round: Claude develops, and Claude, the coordinator, validates.

1. **Spec folder:** `specs/<issue, three digits>-<slug>/` with `spec.md`, `plan.md`, `tasks.md` and `converge.md`. For #135 and #137, finish the folders the Codex worker started.
2. **Failing tests first.** Write the failing tests, run them and record the output in `tasks.md`, then implement.
3. **Green before reporting:**
   - `npm test`
   - `npm run test:eval -- --replay`
   - `npm run test:eval -- --suite rx --replay`
   - `npm run test:archive` (storage work)
   - `npm run test:docker` (#136, #137)
   - Use `--test-concurrency=2` if the host is loaded. Run the browser tests you add or touch; Claude runs the full browser suite serially.
4. **Scope:** edit only the files listed for your story, plus new ones. Ask (`orca orchestration ask`) before touching anything else.
   - Every new HTTP route gets a `ROUTE_INVENTORY` entry in `lib/httpAudit.js`.
   - New env vars go in `.env.example`.
   - Both are pre-authorised, additive only.
5. **Commit:** one local commit ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No push, no PR, no issue changes.
6. **Rules:**
   - Never print or copy `.env`.
   - Never touch `agent-home/memory/*.json`.
   - Send no personal data in requests to outside services.
   - Don't change GitHub repository settings, labels, secrets or issues.
   - Never commit a database password. Local test containers use a throwaway password, and CI uses its documented test-only one.
7. **Storage callbacks are async (#134):** await every `t.op()`, and never nest `authority.write`.

## Shared contracts

### K1: Env value helper (#86 owns)
`lib/envConfig.js` (new) exports:

```js
positiveIntEnv(env, name, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {})
```

- **Unset or blank:** returns `fallback`.
- **Otherwise:** returns the integer, or throws `Error("<name> must be an integer from <min> to <max>")` for a non-integer, a value out of range, `0` when `min >= 1`, a negative number, `abc`, or `1e999`.
- **Applied to:** every variable listed in #86.
  - `BACKUP_MAX_SNAPSHOTS`, `BACKUP_RETENTION_DAYS` and `BACKUP_MAX_SAFETY_SNAPSHOTS` already validate strictly (#80). Move them onto the helper, with the same messages, and keep their tests passing.
- **Round 8 storage settings (#136):** defined with their own parsing in `lib/storage/config.js`, using the same rules and messages. Claude switches them onto `positiveIntEnv` when merging #136 after #86.

### K2: PostgreSQL adapter interface (#135 owns; #136 consumes)
From `lib/storage/postgresAuthority.js`:
- `createPostgresAuthority({ pool | connectionString, schema = "vetscribe", maxAttempts })` returns an object implementing the full authority port.
- `migratePostgres({ pool, schema, appRole })` is idempotent, runs under an advisory lock, and records versions in `schema_migrations`.
- **New in this round:** `postgresHealth(authority)` returns `{ ok, migrationVersion }` and never includes connection details or error text.
- **`close()`** drains the pool.
- **Contract suite:** the same as SQLite, run when `VET_PG_TEST_URL` is set. CI runs a `postgres:16` service.
- **Clinic binding:** the K3 `clinic_id` write-once rule is also enforced in PostgreSQL.

### K3: Clinic binding in the database (#137 owns; #135 mirrors it)
Same as round 7 K2:
- The meta key `clinic_id` can be written once and never changed; the adapter enforces this.
- A legacy `.clinic-id` file is migrated and renamed `.clinic-id.migrated`, never deleted.
- There is a contract test, "meta `clinic_id` is write-once".

### K4: Storage selection (#136 owns)
**`lib/storage/config.js`** reads and validates the storage settings, and `lib/storage/select.js` returns the configured authority.

| Setting | Allowed values | Default |
|---|---|---|
| `VET_STORAGE` | `sqlite` or `postgres` | `sqlite` |
| `DATABASE_URL` | required when `postgres`; never logged | none |
| `VET_PG_POOL_MAX` | 1 to 100 | 10 |
| `VET_PG_STATEMENT_TIMEOUT_MS` | 100 to 600000 | 30000 |
| `VET_PG_IDLE_TIMEOUT_MS` | 1000 to 3600000 | 30000 |
| `VET_PG_SSL` | `require`, `verify-full` or `disable` | none |

- **TLS:** `VET_PG_SSL` must be `require` or `verify-full` when `VET_CLINIC_ID` is set.
- **`createStore`** accepts an injected `authority` and uses it in place of the default SQLite authority. That is the only `lib/store.js` change #136 makes.

## Stories

### #86 Bug: strict timing and retention values (Claude A, 2 pts)
**What to build:**
- K1, applied to every variable in the issue: `BACKUP_INTERVAL_MS`, `SHUTDOWN_TIMEOUT_MS`, `VET_RECOVERY_INTERVAL_MS`, `APPROVAL_TIMEOUT_MS`, `BACKUP_MAX_CHANGES`, plus the three #80 backup settings.
- Each variable gets a sensible `min` and `max`, documented in `.env.example` and the README env table.

**Tests:** each variable rejects `-1`, `0`, `abc` and `1e999`, and accepts unset, blank and the default.

**Files:** `lib/envConfig.js` (new), `server.js` (`start()` defaults only), `lib/agentSession.js` (one line), `lib/store.js` (the `changeLimit` line only), `lib/backups.js` (settings parsing only), `.env.example`, `README.md`, tests.

### #36 Bug: deterministic "opening while another process creates the database" test (Claude B, 2 pts)
**What to build:**
- Find the race in `test/cycle1-review.test.js`, in the "review #15 integration" test, and in its child helper under `test/helpers/`.
- Replace any fixed sleep or timeout assumption with an explicit readiness signal: the child reports "lock held" over IPC or stdout, and the parent only then starts its open.
- Keep the behaviour it covers, which is that the open waits rather than failing.
- **Do not change production code** unless the race is in it. If it is, ask first.

**Evidence:**
- The test passes 50 consecutive full-suite-equivalent runs locally. Use a loop that runs the file 50 times under parallel load, for example alongside `--test-concurrency=4` on the rest of the suite.
- Record the loop command and the results in `tasks.md`.

**Files:** `test/cycle1-review.test.js` (that test only), `test/helpers/*` (its child helper), specs.

### #137 DB-04: No more JSON copies or marker files (Claude C, 3 pts)
**Continue the partial work in `/Users/jbaker/orca/workspaces/vet-agent-build/r7-137`.** It is uncommitted.
- **First:** read it against the issue, `plan-dev-round-7.md`'s #137 section and K3 above. Keep what is correct and finish the rest.

**What to build:**
- **Stop the JSON copies.** The full-collection JSON rewrite after every write is removed.
- **Add the export command.** `npm run export -- --format json [--out <dir>]` is audited as `data.exported`.
- **Keep the legacy import.** The one-time legacy JSON import is kept.
- **Implement K3.** Include the contract test.
- **Update the Docker tests.** Then run `npm run test:docker`.
- **Update the docs:** the README, the runbook, the storage-authority doc and `docs/security/aud-001-oidc-setup.md`.

**Files:** as in round 7: `lib/store.js` (projection and marker paths), `lib/clinicBindingGuard.js`, `lib/storage/sqliteAuthority.js` (meta trigger only), `scripts/export.js`, `package.json` (the script), `test/storage-contract/authority.test.js` (one test), docs, tests including `test/docker/*`.

### #135 DB-02: PostgreSQL adapter (Claude D, 8 pts)
**Continue the partial work in `/Users/jbaker/orca/workspaces/vet-agent-build/r7-135`.** It is uncommitted and includes:
- the adapter, a migration (`001-authority.sql`), a contract factory and an adapter test
- the `pg` pin (8.23.1) and the CI service

**First:** review it against the issue (`gh issue view 135`), `plan-dev-round-7.md`'s #135 section and K2 and K3 above. Keep what is correct and finish the rest.

**What to build:**
- **Schema:** every table on the base branch, including `agent_conversations` and `controlled_substance_log`.
  - Typed key columns plus `data JSONB`.
  - The K3 trigger.
- **Transactions:**
  - `SERIALIZABLE` with bounded retry on `40001` and `40P01`.
  - Chain-head locking for hash-chained logs.
- **Append-only enforced twice:** triggers, plus grants for the migrator and app roles. Tests run as the app role.
- **`postgresHealth`** (K2).
- **Contract suite on PostgreSQL:** run it locally against `postgres:16` in Docker, with a throwaway password you generate. Stop the container afterwards. CI runs the same suite.
- **Checks:** `actionlint` clean, and the audit gate passes with `pg` added.

**Files:** `lib/storage/postgresAuthority.js`, `lib/storage/migrations/pg/`, `lib/storage/authorityPort.js` (docs), `test/storage-contract/`, `test/postgres-authority.test.js`, `package.json`, `package-lock.json`, `.github/workflows/ci.yml` (test-job service only), `.env.example` (`VET_PG_TEST_URL` commented), specs.

### #136 DB-03: Connection, configuration and deployment (Claude E, 5 pts)
Implement the issue (`gh issue view 136`) through K4. Build against the K2 interface.

> **Coordination note:** #135 is being finished in parallel. Copy its `createPostgresAuthority` and `migratePostgres` signatures from `/Users/jbaker/orca/workspaces/vet-agent-build/r7-135/lib/storage/postgresAuthority.js` and treat them as read-only. In your own tests, use a stub authority that implements the port. Claude runs your real-PostgreSQL paths after merging #135.

**What to build:**
- **Readiness:** `/readyz` and `/health` include database connectivity and the migration version, through `postgresHealth`, without exposing details. `/livez` doesn't touch the database.
- **Migration CLI:** `npm run db:migrate` (`scripts/db-migrate.js`) is the one-shot migration job.
- **Docker Compose:**
  - `docker-compose.yml` and `docker-compose.deploy.yml` add a `postgres:16` service with a named volume and a `pg_isready` healthcheck.
  - A one-shot `migrate` service runs before the app.
  - The app uses `VET_STORAGE=postgres` only when the operator sets it; the default compose stays on SQLite.
- **Shutdown:** shutdown drains the pool after in-flight requests (`installShutdown`).
- **Docker tests:** add a Compose rehearsal with PostgreSQL to `test/docker/`. It runs only in the CI docker job and locally when Docker is available.

**Files:** `lib/storage/config.js` (new), `lib/storage/select.js` (new), `lib/store.js` (inject `authority` only), `server.js` (storage selection, readiness and shutdown only), `scripts/db-migrate.js` (new), `package.json` (scripts), `docker-compose*.yml`, `.env.example`, `README.md`, `docs/devops/production-runbook.md` and `docs/devops/storage-authority.md` (PostgreSQL sections), tests including `test/docker/*`.

## Integration (Claude)
1. **Review each branch** for bugs and edge cases. Send fixes back to the same worker.
2. **Merge onto `r8/integration`** in the order #86 → #36 → #137 → #135 → #136.
   - After #137 and #135, run the contract suite against **both** adapters. That covers K3 on PostgreSQL.
   - After #136, switch its settings onto `positiveIntEnv` (K1). Then run the server end to end on PostgreSQL: Compose up, readiness, a smoke prescription, and the browser tests against `VET_STORAGE=postgres`.
3. **Run every suite after each merge**, plus `actionlint` and the audit gate. At the end, also run `test:docker` and `test:archive`.
4. **Wrap up:** fill in Results, push, open the PR, wait for CI (test with PostgreSQL, eval, docker and audit), merge, and close the five issues with evidence.

## Round 9 (DB-001 part B), planned after this round merges
The next three unblocked DB-001 stories are #141 (migration and cutover), #140 (snapshots, archive state and alerts) and #139 (durable sessions). The bugs are two storage and recovery bugs, chosen from #90 (revert orphans visits), #131 (revert re-check) and #34 (stale-proposal overwrite). The full plan is written in `plan-dev-round-9.md` once round 8 is merged.

## Risks
- **Continuing another agent's partial work.** Uncommitted Codex code may be half-finished or wrong. The developers review it against the spec first, and the failing-first tests prove the behaviour.
- **#136 depends on #135.** It is built against a fixed interface (K2) and a stub. Its real-database paths are proven only after the merge, by Claude.
- **The Compose change adds a database service.** The default stays on SQLite, so existing deployments are unchanged until an operator opts in.

## Results
All five stories were built in parallel by Claude developer workers, test-first, each with an SDD folder under `specs/`. #137 and #135 continued Codex's uncommitted round 7 work after reviewing it against the spec. Claude (coordinator) validated each branch by running the suites and reviewing the code, then merged onto `r8/integration` in the order #86 → #137 → #36 → #135 → #136.

| Check (merged branch) | Result |
|---|---|
| `npm test` with `VET_PG_TEST_URL` (PostgreSQL 16) | 1090/1090 plus 1 to-do (#131); 0 skipped |
| Storage contract suite on both adapters | 49/49, including K3 `clinic_id` write-once on SQLite and PostgreSQL |
| Clinical eval replay | 36/36 (capture 100%, safety 100%) |
| Rx eval replay | 24/24 |
| Browser suite (serial) | 33/33 |
| `npm run test:archive` | 16/16 |
| `npm run test:docker` | 25/25, including the real Compose rehearsal on PostgreSQL (migrate, ready, idempotent restart, graceful stop) |
| `actionlint` and audit gate (with `pg` 8.23.1) | clean, pass |

**Review findings fixed before merge**
- **#137 (Low).** `data.exported` was audited as a success before the files were written. Files are now written first, each atomically. A failed write is audited as a failure with a closed reason code, and partial files are removed.

**Design corrections by the developers**
- **#135** replaced two parts of Codex's partial design that its failing-first tests disproved:
  - A second writer could keep an out-of-date snapshot and insert a duplicate idempotent event. Writers now `LOCK TABLE chain_heads IN EXCLUSIVE MODE` before reading.
  - `IDENTITY` columns left gaps that would stop the archive. Sequences are now `max + 1` under the lock, and a shared contract test checks this.
- **#137** moved the export's default output away from the current directory (which could have put clinical JSON in the repo root) to `<data dir>/backups/exports/<time>/`, which is git-ignored.

**Integration changes by Claude**
- #136's integer storage settings now use #86's shared `positiveIntEnv` helper (K1).
- The README keeps #86's ranged rows plus #136's new storage rows. `.env.example` keeps both sections.
- #136's readiness test now cleans up a legacy `.clinic-id` that #137 migrates to `.clinic-id.migrated`.

**Approved deviations**
- **#136:** one `authority: configuredAuthority()` line each in `lib/agentSession.js` and `agent-home/mcp/server.js`, so the web app and MCP always share the same storage. It also adds a new `deploy/postgres-init.sh` that reads passwords only through psql `\getenv` and never logs them.
- **#135:** the `pg` pin was added to the dependency baseline test.
- **#36:** one helper import line in `test/cycle1-review.test.js`.

**Deploy notes**
- **Default stays SQLite.** PostgreSQL is opt-in with `COMPOSE_PROFILES=postgres VET_STORAGE=postgres`.
- **TLS is required in clinic mode.** `VET_PG_SSL` must be `require` or `verify-full` when `VET_CLINIC_ID` is set.
- **New `npm run export`.** `patients.json` and `visits.json` are no longer written on every save; use the export command when you need them.
- **Stricter timing settings.** The timing and retention settings now refuse zero, negative or non-integer values at startup.

