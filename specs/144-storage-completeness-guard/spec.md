# DB-11 Storage completeness guard

Tracked in [#144](https://github.com/jbaker7989/VetManagementService/issues/144).

## Acceptance criteria

- **AC1.** A CI test runs the full suite and a scripted e2e session with file-system writes recorded. It fails if anything is written outside an allowlist: the OS temp directory for tests, eval artefacts, and the catalog build outputs from the refresh job.
- **AC2.** A test asserts that the in-memory stores listed in Scope are gone or backed by the database.

## Scenarios

1. A developer runs the storage guard. An unexpected write fails the gate and reports its path.
2. A staff member signs in, creates records, uses chat, reviews a proposal and confirms an intake. A snapshot is captured in the database. The PostgreSQL server needs no writes in its clinic data directory.
3. A service or storage connection is reopened. The durable state for the inventory can be read or contested through the new connection.
