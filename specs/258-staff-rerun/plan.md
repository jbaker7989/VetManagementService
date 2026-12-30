# #258 implementation plan

The dispatched `jbaker7989/bug-258-owner` worktree starts at `2f8887c5d65d66a645d4c6cce8f16e89c7c9c449` from [#257](../257-abandoned-attempt-audit/converge.md). The historical #57 baseline `3d5faf9` returns the waiting ID without advancing its deadline. The dispatched base already contains `rerunPatch`, with admission, audit and queue writes still split across transactions.

- **AC1.** Preserve `rerunPatch`, the injected SQLite clock and the PostgreSQL transaction clock. Reuse the existing approval supersession path and the deferred provider gate.
- **AC2.** Use the existing `appendAuditEvent` call as the boundary for a staff request. Recheck clinic switch state under the authority writer and select or create a job within the same transaction as the successful audit. Preserve #257's running-job priority and use the existing paginated listing to cover the whole queue. Keep the existing API response contract in `server.js`.
- **AC3.** Exercise the pure scheduling decision, two real authority connections, and authenticated staff and admin HTTP with a scripted worker. Hold the POST at the audit boundary before it can enter the authority transaction. Verify the historical scheduling failure separately by restoring the old reuse behavior in an isolated red worktree.

No schema migration is required. An authority failure rolls back both the job and the successful request event. The coordinator owns the integration and publication gates.
