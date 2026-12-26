# Plan: #238 Clinic export reads the configured authority

## Cause
`exportCollections` checked for `vetscribe.sqlite` in the data directory and built `createStore({ patientsPath, visitsPath })` with no `authority`, so the store always opened the default SQLite authority. With `VET_STORAGE=postgres` it exported the historical SQLite file and wrote `data.exported` there. On a fresh PostgreSQL volume with no SQLite file it refused.

## Design
`scripts/export.js` only. `lib/storage/select.js` and the store are unchanged.

```js
// Pure: chooses the backend and the clinic to verify. Throws a fixed, value-free refusal.
export function exportBackend(env = process.env)
  // -> { storage: "sqlite" | "postgres", mode: "development" | "production", clinicId: string | null, config }

// loaders: test seam passed to selectAuthority (fake pg/adapter). Production callers pass nothing.
export async function exportCollections({ dataDir, out }, { env = process.env, loaders } = {})
```

1. `exportBackend(env)`:
   - `mode = operatingMode(env, { fallback: "development" })`. An invalid `VET_MODE` throws.
   - `config = readStorageConfig(env)`. This is the same validation the server uses. Its errors name variables, never the URL.
   - Production and blank `VET_STORAGE`: refused (D3).
   - `clinicId` comes from `VET_CLINIC_ID`, validated with `createClinicIdentity`. Production without one is refused.
2. `exportCollections`:
   - `authority = selectAuthority(config, loaders)`. This is `undefined` for SQLite, so the store keeps its default SQLite authority exactly as before.
   - SQLite only: refuse when `vetscribe.sqlite` is missing (unchanged).
   - PostgreSQL: the SQLite path is never touched. No existence check and no SQLite authority are created, so no file is opened, created or migrated.
   - `store.checkReady()`, then `store.getClinicBinding()`. When `clinicId` is set and differs from `authorityClinicId` (including `null`), export refuses with `CLINIC_BINDING_MISMATCH` before anything is written.
   - `store.readState()` is the snapshot: one `authority.read`. On PostgreSQL that is `REPEATABLE READ READ ONLY`, and on SQLite it is one read transaction. Both collections come from it.
   - The audit actor is `export-cli` with the verified clinic. `appendAuditEvent` writes to the same store, which means the same authority.
   - Cleanup on failure (follow-up): before `mkdir -p`, export records every missing directory from `--out` up to its deepest existing ancestor. On failure it removes them deepest first with `rmdir`, which removes only empty directories, and stops at the first one that isn't empty. An existing directory, or a new one that gained unrelated content, is never removed.
   - File writing, modes (`0700` directory, `0600` files, `wx` then rename), the failure audit, the closed failure reasons and the cleanup when the success audit can't commit are unchanged.
   - `store.close()` in `finally` closes the PostgreSQL authority and drains its pool.
3. CLI: unchanged fixed failure line, exit code 1.

## Decisions
- **D1: no cached selection.** `configuredAuthority()` caches per process for the server's shared store. Export is one-shot and the tests vary the environment per call, so it calls `selectAuthority(readStorageConfig(env))` directly. The selection is the same; only the caching differs.
- **D2: binding is verified, never created.** `store.bindClinic` would write an unbound authority's binding. Export compares the binding instead, so a read-only command can't bind a volume.
- **D2a (V-8): a leftover `.clinic-id` marker refuses.** `checkReady()` and `getClinicBinding()` migrate a legacy marker into the authority's binding (a write) and rename the file. Export therefore checks for `<data-dir>/.clinic-id` (any file type) before opening storage, and refuses with the fixed unbound-authority error (`CLINIC_BINDING_MISMATCH`). It never consumes, renames or writes the marker. Starting the server performs the migration.
- **D3: production with SQLite.** SQLite export is **allowed in production only when `VET_STORAGE=sqlite` is explicit**. Production with `VET_STORAGE` unset is refused with "Production export needs VET_STORAGE set to postgres or sqlite".
  - Why not refuse outright? Today the server still starts on SQLite in production. The SEC-03a startup refusal is deprecation 6, which hasn't landed. Refusing export outright would leave a production SQLite clinic unable to export its own data.
  - Why not allow an implicit default? The bug is a silent read of the wrong authority. An operator shell that lacks the deployment's `VET_STORAGE` would quietly fall back to the SQLite file. Both compose files set `VET_STORAGE` explicitly (`${VET_STORAGE:-sqlite}` or `postgres`), so deployed containers are unaffected.
  - When SEC-03a's startup refusal lands, export should refuse production SQLite as well. This is a follow-up for that story.
- **D4: development defaults are unchanged.** Missing `VET_MODE` means development. Unset `VET_STORAGE` means SQLite, as before, including the "No clinic database" refusal.

## Test design
| Level | File | What it proves |
| --- | --- | --- |
| Unit | `test/export-authority-unit.test.js` | `exportBackend` matrix (storage × mode × clinic); fixed, secret-free refusals; PostgreSQL selected through injected loaders exports only the PostgreSQL rows and never touches the SQLite file; unready PostgreSQL refuses with no files; both collections come from one read transaction; clinic mismatch refuses |
| Integration | `test/export-authority-integration.test.js` | Real SQLite: explicit, default and production-explicit export; clinic mismatch. Real PostgreSQL (`VET_PG_TEST_URL`): rows and success audit in PostgreSQL with a conflicting SQLite file present; success-audit failure leaves no files and audits nothing; write failure audits `failure` in PostgreSQL; unmigrated database refuses with no files and no DDL |
| End-to-end | `test/export-authority-e2e.test.js` | `npm run export` child process. Always: fake-pg hooks (real selection, fake driver), an unreachable PostgreSQL that refuses without leaking, and production with implicit SQLite refused. With `VET_PG_TEST_URL`: real PostgreSQL with a conflicting SQLite file; output has only the PostgreSQL patient, the PostgreSQL audit has `data.exported`, and the SQLite file is byte-for-byte unchanged |

The existing `test/no-json-copies.test.js` export tests cover SQLite permissions, audit cleanup and the missing-database refusal. They remain as regression coverage for AC3.
