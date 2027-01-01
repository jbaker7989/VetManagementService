# Clarifications

- Cleanup applies to published copies removed after failed retention, a known rollback or a duplicate import detected inside the write transaction. A duplicate import can have a valid prior commit and still fail its own cleanup.
- A failed sync after removal means the directory's absence might be lost during a host crash. One warning covers both removal and sync failures.
- Text adds one diagnostic line. JSON adds one fixed `retentionCleanup` message in the existing failure object. A primary refusal retains its refusal outcome and exit code.
- A restart uses the existing stale-staging sweep and ledger checks. A published directory left by a failed removal requires reconciliation against provenance before manual removal.
