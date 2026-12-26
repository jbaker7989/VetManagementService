# #238 Clinic export reads the configured authority

**Issue:** [#238](https://github.com/jbaker7989/VetManagementService/issues/238) · **Round:** 14 · **Priority:** P1 · **Points:** 3
**Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-14.md`, section "#238 Export reads the configured authority". #238 owns `scripts/export.js` and its tests.

## Story
As an operator, I want an explicit clinic export to read the configured authority after cutover and record its audit event there.

## Acceptance criteria
Issue criteria verbatim (I1 to I4), followed by the round plan's traceable criteria (AC1 to AC4). AC*n* refines I*n*.

- **I1** For a configured PostgreSQL backend, export a consistent snapshot from PostgreSQL even if a historical SQLite file is present, and write the export audit event to the same authority.
- **I2** Verify clinic binding. Missing or unready authority refuses export without creating a database, leaking credentials or leaving files behind. Preserve existing permissions and audit failure cleanup.
- **I3** Preserve explicit SQLite export for supported development and cutover workflows.
- **I4** Add unit coverage for backend selection, integration coverage for both adapters and audit failure cleanup, and a command-line end-to-end test that seeds conflicting synthetic records and proves only the selected authority is exported.

- **AC1** When PostgreSQL is configured (`VET_STORAGE=postgres`), export a consistent snapshot from PostgreSQL even if a historical SQLite file is present, and write the `data.exported` audit event to the same authority.
  - Read both collections from one read snapshot (one `authority.read`, or `readState` if that is already one transaction), so a concurrent save can't split them.
  - Never open, create or migrate the SQLite file on this path.
- **AC2** Verify the clinic binding.
  - A missing or unready authority refuses export without creating a database, leaking credentials (no connection string, password or host in output or audit) or leaving files behind.
  - Keep the existing permissions (directory `0700`, files `0600`, write `wx` then rename) and the audit-failure cleanup: no unaudited clinical bytes remain if the success event can't commit.
- **AC3** Keep explicit SQLite export for development and cutover.
  - With SQLite selected (the default when `VET_STORAGE` is unset or `sqlite`), behaviour is unchanged, including refusing when there's no database file.
  - Decide in `plan.md` whether production mode with SQLite is allowed for export (SEC-03a refuses SQLite at startup in production), and test the decision.
- **AC4** Testing:
  - unit coverage for choosing the backend;
  - integration coverage for both adapters and the audit-failure cleanup;
  - a command-line end-to-end test that seeds conflicting synthetic records (a "PostgreSQL patient" and a different "SQLite patient") and proves only the selected authority is exported.

## Clarifications (recorded decisions)
- **Q: Where is the backend chosen?** In `scripts/export.js`, from `readStorageConfig(env)` and `selectAuthority(config)` in `lib/storage/select.js`. Export doesn't use the cached `configuredAuthority()`: it is a one-shot command, and choosing per call lets the tests pass their own environment. `lib/storage/select.js` is unchanged.
- **Q: What does "verify clinic binding" mean for a command?** When `VET_CLINIC_ID` is set, the authority's recorded binding must equal it, or export refuses before writing anything. Export never binds an unbound authority, because binding is a write and export is read-only. An authority with no binding is refused when a clinic is configured. Without `VET_CLINIC_ID` (development only), the actor's clinic is the authority's own binding, as before.
- **Q: Production with SQLite?** See `plan.md`, decision D3: allowed only when `VET_STORAGE=sqlite` is set explicitly. Production with `VET_STORAGE` unset is refused. Production also needs a valid `VET_CLINIC_ID` that matches the binding.
- **Q: Missing `VET_MODE`?** Development, which keeps the existing behaviour for local runs. An invalid `VET_MODE` is refused.
- **Q: "Missing" authority on PostgreSQL?** `VET_STORAGE=postgres` without a valid `DATABASE_URL` is refused by the configuration reader, whose messages never include the URL. An unreachable or unmigrated database fails `checkReady()`, and PostgreSQL `ready()` never runs DDL.
- **Q: What does a refusal print?** The command line keeps its single fixed failure line, which contains no path, host or password. Configuration refusals have fixed messages naming variables only.

## Out of scope
- SEC-03a's startup refusal of SQLite in production (#190 follow-up); export follows the decision in `plan.md` until then.
- Changes to the store, the authorities or `lib/storage/select.js`.
