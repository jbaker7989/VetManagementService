# speckit.converge · #342

Reviewed the live issue, specification, clarification, checklist, plan, task list,
production paths and evidence. The agent applied this Spec Kit action from
Specify CLI 1.0.13. The checkout has no executable Spec Kit workflow installed.

| Issue AC | Tasks | Verified behavior |
| --- | --- | --- |
| AC1 | T1, T2, T3 | Migration 011 starts with the old floor. Overlap admits legacy reads and rolls back a refused hop's audit and head. A still-eligible login, an open app session and an open archive session independently prevent activation. The worker keeps the queued job at zero attempts. No legacy process reads the authority after successful activation. |
| AC2 | T2 | Separate pinned prior bridge and current processes read the same disposable PostgreSQL authority. Each reader order verifies the legacy row, depth-1 root, depth-2 child, linked response and committed head. Both verify the retained records and the same signed archive. |
| AC3 | T1, T2, T3 | The released migration prefix and 010 checksum remain intact. Migration replay is idempotent. Fresh and upgraded schema checksums agree, and only explicit activation raises the floor. Legacy hashes are unchanged. Modified hop metadata fails verification. Cross-clinic message and archive access are refused. Pre-activation legacy rollback and post-activation bridge rollback pass readiness. The SQLite importer waits for the same gate and preserves the imported hop hash. |
| AC4 | T3 | The production activation command and managed release preflight run against real PostgreSQL. The authenticated close creates a job that the real worker claims after activation. The admin chain endpoint and the independently opened archive verify the worker's valid conversation. |

The bridge and activation procedure is documented in the
[database migration runbook](../../docs/devops/database-migrations.md#agent-hop-reader-activation-342).
Implementation and verification revisions and exact commands are recorded in
the [evidence index](evidence/README.md).

All six story cases passed at the final code revision and inside the full
storage-guard test run. The broader release gate still has two failures.
The SQLite #258 race reproduced on the plan baseline, and HA-04 passed when
rerun in isolation. [Regression excerpts](evidence/regressions.log)
