# Claim discovery plan

Use `listState({ now, owner, afterSeq, limit })` from #261. Each authority seeks by sequence, applies existing owner and expiry filters and limits its response. Consume the pages in order and stop at the first claimable row. Keep one page in memory. Share cursor validation with #261's switch visitor, and keep the claim result shape used by callers.

SQLite holds its existing immediate writer transaction. PostgreSQL acquires the authority writer lock before taking the snapshot and reading the database clock. Reserve the selected row under that same lock. Failed transactions roll back and the PostgreSQL retry starts a new scan with its own decision time. No offset or cross-invocation cursor is needed. The total scan can span the full live open queue.

Use the existing adapter fixtures and clinic worker harness. Seed synthetic backlog rows through the authority. Test both real adapters with separate connections and a deterministic page barrier, and expire the running row using the authority clock. Use authenticated staff, a fixed job clock and a scripted model in E2E.

```sh
node --test test/remediation-340-{unit,integration,e2e}.test.js
node --test test/ma16-switch-paging-*.test.js test/ma16-switches-*.test.js test/ma16-ma15-integration.test.js test/ma15-{recovery,durable-triggers,durable-triggers-e2e}.test.js test/durable-state-*.test.js test/storage-contract.test.js test/postgres-authority.test.js
```
