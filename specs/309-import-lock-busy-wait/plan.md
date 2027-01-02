# Implementation plan

1. Verify two overlapping real SQLite imports on the round plan base. Hold the first import at `beforeCommit` and identify the failing operation in the second.
2. Add tests of the lock retry loop, fenced renewal across commit and rollback, the real SQLite overlap, and the operator's npm entry point.
3. Use one elapsed-time budget when acquiring the import lock. Retry typed SQLite contention from readiness or a claim. Preserve all other errors. Add an import-specific SQLite setup timeout through the store to bound the attempts.
4. Refresh local, still-fenced leases inside the SQLite write transaction before it unlocks. Roll back the transaction work to a savepoint on a callback error while preserving and committing the fenced refresh.
5. Document the wait and retry outcomes. Run the targeted module suites and the SQLite storage contract, audit gate, and diff check.
