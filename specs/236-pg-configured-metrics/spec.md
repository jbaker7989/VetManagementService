# Spec: #236 Configured PostgreSQL pool and retry metrics are missing

Issue: [#236](https://github.com/jbaker7989/VetManagementService/issues/236) (bug, deterministic, P2). Plan: round 16, section #236. Base `397714a`.

## Story (verbatim)

As an operator, I want the running application's PostgreSQL adapter to expose its pool and retry measurements so I can see capacity and contention.

## Reported defect

On a disposable PostgreSQL 16 database with the real migrations and the normal configured storage selector, the pool (`vet_db_pool_connections`) and transaction retry (`vet_db_transaction_retries_total`) families had no samples and the `database` source was absent. The adapter (`createPostgresAuthority`) exposes `metrics()`, but the lazy authority returned by `selectAuthority` / `configuredAuthority` (`lib/storage/select.js`) does not, so the collector (`collectOperationalGauges`, `lib/metrics.js`) skips the source. Existing tests use the adapter directly and bypass the wrapper.

## Acceptance criteria (live issue, verbatim, numbered)

- **AC1.** A normally configured PostgreSQL app exports pool samples, retry counters, and the database source status.
- **AC2.** The configured authority reuses its existing pool. Failed or misbound storage and SQLite retain their documented availability and missing-value behavior.
- **AC3.** Unit coverage verifies delegation. Integration coverage exercises the real selector and PostgreSQL. End-to-end coverage scrapes the normal production-shaped app and verifies samples and absence of credentials or IDs.

Plan elaboration (round 16): AC1 checks the normal exposition format and a real retry or a deterministic retry counter fixture. AC2 covers startup failure, a closed authority, SQLite, unbound or wrong-clinic and unavailable storage against the published contract (`docs/devops/metrics.md`): `0` versus absent, and no clinic, connection or credential labels.

## Functional requirements

- **FR1 (AC1, AC3).** The lazy PostgreSQL authority exposes `metrics()`, returning the adapter's `{ pool, retries }` unchanged.
- **FR2 (AC2).** `metrics()` goes through the wrapper's memoised `open()`: the same pool and adapter authority as every transaction. It never builds a pool or authority of its own.
- **FR3 (AC2).** After `close()`, or when opening fails, `metrics()` rejects with `STORAGE_UNAVAILABLE` (no driver or connection text). The collector then reports `vet_metrics_source_up{source="database"} 0` and prints no `vet_db_*` samples, only their HELP and TYPE lines.
- **FR4 (AC2).** Unchanged: an unverified clinic binding means the database source is 0 and `metrics()` is not called; SQLite selects no authority, so there is no `database` source and there are no `vet_db_*` samples.
- **FR5 (AC1, AC2).** The exposition uses only the closed `state` and `reason` labels. No credential, URL, host, port, schema, database name, clinic, staff or record identifier appears.

## Clarifications (Spec Kit clarify)

- **Q1. Should a scrape that comes before the store's first transaction open the pool?** Yes. It opens the memoised pool that the store then uses, as `health()` already does. That is not an extra pool (FR2), and in `server.js` the clinic binding check opens it before the database source is read in any case.
- **Q2. Unreachable database, but the pool exists?** If the binding is not yet verified, it fails and the database source is 0 (FR4). If the binding is cached and the database later becomes unreachable, the pool figures are still real process measurements (for example `waiting` > 0), so the source stays up. Readiness reports database health separately. This matches the existing direct-adapter behavior and the contract ("whether a metrics source answered").
- **Q3. Configured selector in-process vs `configuredAuthority`?** `configuredAuthority` memoises `selectAuthority(readStorageConfig(env))` once per process, and importing `server.js` fixes it to the test runner's environment. The integration test therefore calls `selectAuthority(readStorageConfig(env))` with the real loaders. The e2e test covers `configuredAuthority` itself through `node server.js`.
- **Q4. Real or fixture retry?** Real. The integration test forces a real `40001` against the configured authority's SERIALIZABLE write by having a concurrent fixture connection update the row it read. The unit test uses deterministic stub counters (3 and 1).
- **Q5. Scope.** #237 (overlapping scrapes) is out of scope. The collector's single-flight logic is unchanged.

## Checklist (Spec Kit checklist)

- [x] Every AC is testable and mapped to at least one test at the unit, integration and e2e levels (tasks.md).
- [x] Each missing-value case named in the contract is checked: closed, failed start, misbound, unreachable, SQLite.
- [x] Measured zero vs absent is asserted explicitly (`waiting` 0, retries 0, versus no `vet_db_*` samples).
- [x] Privacy is checked: exposition and process output exclude the password, URL, port, schema, clinic, staff, client ids and tokens.
- [x] Synthetic data only, disposable PostgreSQL databases or containers, no `.env`, no paid model calls.
- [x] The test fixtures tear down in a fixed order (#241): the app stops, then the store pool, then the fixture pool, then the database or container is dropped.
- [x] Documentation: `docs/devops/metrics.md` has a missing-values row for closed or failed PostgreSQL storage.
