# #309 Legacy import lock wait

- **AC1:** `acquireImportLock` treats a `STORAGE_BUSY` from `acquireLock` as "not yet acquired" and keeps waiting until the deadline, then refuses with `IMPORT_IN_PROGRESS` (exit 2).
- **AC2:** an integration test holds the first import's write transaction past the busy timeout (`beforeCommit`), and the second run gets `IMPORT_IN_PROGRESS` or `already_imported`, never `failed`.
- **AC3:** the SQLite lease renewal can't lapse while its own holder runs a write (for example, renew outside the shared queue, or a TTL longer than the busy timeout), with a unit test.
