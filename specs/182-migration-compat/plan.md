# Plan

- Add a SQL policy check, compatibility metadata, a read-only ledger probe, and a rolling preflight against the live images.
- Exercise the previous ref in a temporary Git worktree against disposable PostgreSQL schemas migrated by this branch.
- Bootstrap risk: pre-bridge images require an exact ledger. Use #275 for the initial release and allow only the verified bootstrap mismatch in CI. A source marker disables the CI exception after that release.
