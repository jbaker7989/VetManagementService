# #134 DB-01: Async authority port

## Requirements and acceptance criteria

- AC1 Every transaction operation returns a promise. Domain callers await the port, including migrations, projection repair, prescription lookups and lease handles.
- AC2 Async read/write callbacks retain one consistent transaction across awaits. SQLite uses BEGIN IMMEDIATE for writes and commits only after work completes; failures roll back.
- AC3 A per-authority mutex excludes all other connection statements during transactions. Nested authority operations fail promptly with a clear error.
- AC4 A reusable adapter contract covers every existing operation, append-only tables, requests, event paging, lease fencing, both chain heads, catalog acknowledgements and crash hooks.
- AC5 Existing behavior and all required regression suites remain green.

## Clarify

K1–K3 and K5 belong to other stories. K4 governs this change. Convert every existing base-branch call site; coordinator converts new operations from parallel stories at merge. Coordinator approved awaiting lease handle consumers in workflowAudit.js and deliveryOutbox.js and their tests (msg_b01dcf4fa6e2).

## Scenarios

An async callback writes, yields, then throws: no durable changes survive. Concurrent writes and reads cannot observe uncommitted work. A nested write rejects instead of waiting on its own queue. A recovered lease owner cannot append protected evidence. An idempotent retry returns the original committed result.
