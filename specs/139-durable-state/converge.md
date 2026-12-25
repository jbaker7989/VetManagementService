# Converge: #139 DB-06 durable session and workflow state

| AC | Result | Evidence |
|---|---|---|
| AC1 tables | Met. Six state tables (`id`, `seq`, `owner`, `data`, `expires_at`) and `rate_windows` on SQLite (additive DDL, `durable_state_schema_version 1`) and PostgreSQL (`003-durable-state.sql`; `rate_windows` is `UNLOGGED`). None is append-only; the runner's grants cover them. | contract (both adapters), PostgreSQL health test (migration 3) |
| AC2 port | Met. `STATE_TABLES` allowlist and ten operations in `AUTHORITY_TX_METHODS`, on both adapters. Takes and capped adds run under the write lock; rate windows are one `INSERT … ON CONFLICT … RETURNING`. | contract inventory test and four durable-state contract tests |
| AC3 OIDC | Met. A state row is keyed by SHA-256 of the state; the nonce and verifier are AES-256-GCM sealed under a key derived from the state (useless without it, tamper-evident). Staff sessions are keyed by SHA-256 of the cookie. The state is taken atomically before the token exchange, so a replay is refused on every replica. | unit 1, e2e |
| AC4 sessions | Met. Staff and chat sessions survive restarts and are valid on every replica. A durable staff session is re-checked against the current `VET_STAFF_MEMBERS` on every use, so removing a subject still ends its sessions at the restart that applies it. | integration 2, e2e |
| AC5 pending uploads | Met. Single use across processes (atomic owner-checked take). | integration 2, unit 5 |
| AC6 approvals | Met. The gate stores the durable view of each action (every own data field, so K3 `baseVersion` is kept). Every claim is the durable take; a proposal from another process or an earlier one is rebuilt and decided through the same path. The shutdown `cancelAll` is replaced by `releaseLocal()` (answers this process's waiting agent turns; stored proposals stay pending). Restart recovery skips stored proposals and their runs. `sweepExpired()` records `expired` once across replicas. | unit 2, integration 3–4, e2e |
| AC7 integration outcomes | Met. `proposal_outcomes` rows per machine client; the gate's settlement listener writes the final outcome in whichever process settles it. | integration 5, e2e |
| AC8 rate limits | Met. Shared windows with per-limiter scope (`chat`, `upload`, `rx`). | unit 4, contract, e2e |
| AC9 sweep | Met. `start()`'s recovery interval runs `durableState.sweep()` then `approvalGate.sweepExpired()`. | contract sweep test, integration 6 |
| AC10 replicas | Met. Two (then three) app processes on one PostgreSQL schema as the unprivileged app role. | `test/durable-state-replicas-e2e.test.js` |
| AC11 docs | Met. `docs/security/aud-001-oidc-setup.md` no longer states the one-replica limitation and explains revocation with durable sessions. | — |

## Deviations
1. **Approved by the coordinator, wiring only:**
   - `lib/store.js`: a read-only, enumerable `authority` property on the store.
   - `lib/agentSession.js`: the process approval gate gets `createDurableState({ authority: store.authority })`.
   - `lib/eval/approver.js`: awaits `gate.list` and `gate.describe`. `lib/eval/worker.js` needed no change (it already awaits `cancelAll`).
   - Existing tests: `await` added where they call the now-async APIs (gate `list`, `listForStaff`, `describe`, `reject`, the registry, the pending store, the limiter, the bridge's `get`), plus `async` on the callbacks that now contain an `await`. No assertion was changed.
2. **`test/postgres-authority.test.js` health assertion.** It expected `migrationVersion: 1`. With 003 it is 3, so it now reads the newest number from the migrations directory (this also stays correct after #140's 002 merges).
3. **Generic state operations, not one set per table.** Ten operations over an allowlisted table name keep the port small and the same on both adapters. The tables are still separate, as the plan lists them.
4. **SQLite "two processes" in one test process run sequentially.** A node:sqlite connection waits for another connection's file lock synchronously, so in-process concurrency would deadlock until the busy timeout. Cross-process single use rests on the write lock; real concurrency is covered on PostgreSQL by the e2e test.
5. **Staff session re-check (security).** Not in the plan. A restart used to be the way to revoke access; without the re-check a durable session would have outlived a removed subject.

## Notes for integration
- **K3 (#34):** `durableAction()` keeps every own data field, so `baseVersion` is stored. A rebuilt action uses the same `withRuntime()` apply closure as a fresh one. If #34 passes `baseVersion` through the apply context, add it there (one place) so both paths check it.
- **K2 (#141):** the registry needs `oidc_states`, `staff_sessions`, `chat_sessions`, `pending_intakes`, `pending_approvals`, `proposal_outcomes` (key `id`, copy order `seq`) and `rate_windows` (key `key`; disposable, may be skipped or copied empty). None is append-only or hash-chained.
- **Not done:** `docs/devops/production-runbook.md` (not in this story's files) still says rate-limit buckets are process-local, near line 83.
- **Known limits:** after a restart, or when another replica decides, the original agent turn is gone or is told only the recorded terminal (an approval reports `withheld`). An MCP run whose proposal is decided after a restart is closed by lease recovery, not by the bridge.

## Final results
Node 24.20.0, PostgreSQL 16 (throwaway container, `VET_PG_TEST_URL` set), `--test-concurrency=2`:

| Suite | Result |
|---|---|
| `npm test` (with PostgreSQL) | 1111 tests: 1110 pass, 0 fail, 1 todo (pre-existing) |
| New tests | unit 5, integration 6, e2e 1, contract +4 per adapter: all pass |
| `npm run test:eval -- --replay` | PASS, 36/36 cases (capture 100%, safety 100%) |
| `npm run test:eval -- --suite rx --replay` | PASS, 24/24 cases |
| `npm run test:docker` | 25/25 pass (the PostgreSQL rehearsal applies 003 as the migrator with real grants) |

No browser tests were touched. No new HTTP routes (no `ROUTE_INVENTORY` change) and no new environment variables.
