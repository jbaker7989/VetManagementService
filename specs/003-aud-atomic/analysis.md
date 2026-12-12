# Analyze #15

Preimplementation: issue ACs map to spec and cycle plan; public API/ownership is defined in shared contract.

## Post-implementation analysis
- Coverage: every AC (15-A..D) has unit, real-datastore integration and normal-entry E2E coverage (tasks.md table). Edge cases from the cycle plan: append failure (DB trigger), read-only/garbage DB (health unavailable, readiness 503), busy storage (STORAGE_BUSY), invalid snapshots, no legacy files, malformed/partial migration, SIGKILL before/after COMMIT, concurrent distinct requests across processes, concurrent same request IDs, same ID with changed body.
- Contract conflicts found and resolved: (a) contract says "target or bounded scope"; #16 sends both for collection reads and neither for auth events → accepted (clarify 2). (b) #16 metadata keys beyond the initial allowlist → allowlist extended with shape validation (clarify 3).
- Contract conflict NOT resolvable inside #15 ownership: #16 passes one HTTP `requestId` to `commitIntake`, which performs one mutation per CSV row; the contract makes a requestId identify one operation, so row 2+ fails `REQUEST_CONFLICT`. Fix belongs in server.js or lib/intake.js (derive `${requestId}.row-${n}`); reported to coordinator.
- Identity: actors come only from trusted context; unknown actors explicit; clinic mismatch rejected in mutations, public append and restore.
- Redaction: events contain field names only; revisions with values live in a separate table and the compatibility change log; storage error messages are generic.
- Residual risks: synchronous busy wait (≤5 s) blocks the event loop while another process holds the lock; projections can lag after a post-commit crash until next write/start (by design).
