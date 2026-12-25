# Development plan, round 9 (DB-001 part B): #90, #34, #140, #139, #141

**Date:** 2026-12-25 · **Base:** `main` at 9b53cbf (round 8 merged, PR #149) · **Total:** 23 points
**Epic:** DB-001 PostgreSQL storage (#133), top priority

| Order | Issue | Title | Type | Pts | Worker |
|---|---|---|---|---|---|
| 1 | #90 | Bug: reverting a patient creation orphans its visits and prescription records | Bug, P2 | 2 | Claude A |
| 2 | #34 | Bug: approving a stale proposal overwrites a newer edit | Bug | 3 | Claude B |
| 3 | #140 | DB-07: Snapshots, archive state and alerts in the database | Story, P1 | 5 | Claude C |
| 4 | #139 | DB-06: Durable session and workflow state | Story, P1, security | 8 | Claude D |
| 5 | #141 | DB-08: Migration tool and cutover | Story, P0 | 5 | Claude E |

**Why these.**
- **The stories.** With round 8, the service can *run* on PostgreSQL.
  - **#141** is the remaining P0. It moves an existing SQLite clinic to PostgreSQL, with proof that nothing changed.
  - **#140** removes the last file-based operational state: snapshots, the archive checkpoint and lock, and alerts.
  - **#139** removes the in-memory state that makes a restart lose sign-ins and pending work, and that limits the service to one web replica.
- **The bugs.** Epic #133 has no bugs of its own. These two open data-integrity bugs sit on the paths these stories touch.
  - **#90:** a revert orphans visits and deletes prescription records, on the recovery path #140 moves into the database.
  - **#34:** approving a stale proposal silently overwrites a newer edit. The approval state becomes durable in #139.

All five run **in parallel**. Claude merges them in the order above. **#141 merges last.** During that merge, Claude adds #140's and #139's new tables to #141's table registry (K2), so the migration tool copies and verifies them too.

## How every worker works (SDD + TDD)
Claude develops, and Claude, the coordinator, validates.

1. **Spec folder:** `specs/<issue, three digits>-<slug>/` with `spec.md`, `plan.md`, `tasks.md` and `converge.md`.
2. **Failing tests first.** Run them and record the results in `tasks.md`. Then implement.
3. **Green before reporting:**
   - `npm test` **with PostgreSQL**. Run a throwaway `postgres:16` in Docker and set `VET_PG_TEST_URL`. Generate a password; never commit it. Stop the container afterwards.
   - `npm run test:eval -- --replay`
   - `npm run test:eval -- --suite rx --replay`
   - `npm run test:archive` (#140, #141)
   - `npm run test:docker` (#139, #140, #141)
   - Run the browser tests you add or touch. Use `--test-concurrency=2` if the host is loaded.
4. **Scope.** Edit only the files listed for your story, plus new ones. Ask (`orca orchestration ask`) before touching anything else.
   - New HTTP routes get a `ROUTE_INVENTORY` entry.
   - New env vars go in `.env.example`.
   - Both are pre-authorised, additive only.
5. **Commit.** One local commit, ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No push, PR or issue changes.
6. **Never:**
   - print or copy `.env`
   - touch `agent-home/memory/*.json`
   - send personal data to outside services
   - change GitHub repository settings, labels, secrets or issues
   - commit a database password
7. **Storage callbacks are async.** Await every `t.op()`, and never nest `authority.write`.
8. **Every new storage operation is implemented on both adapters,** SQLite and PostgreSQL. It is added to `AUTHORITY_TX_METHODS`, and covered by the shared contract suite (`test/storage-contract/authority.test.js`), so it runs on both.

## Shared contracts

**K1: Schema changes.**
- **SQLite:** additive DDL in `lib/storage/sqliteAuthority.js` (`CREATE TABLE IF NOT EXISTS …`).
- **PostgreSQL:** numbered migrations, with fixed numbers so they never collide:
  - #140 adds `lib/storage/migrations/pg/002-snapshots-archive-alerts.sql`.
  - #139 adds `003-durable-state.sql`.
  - #90, #34 and #141 add **no** schema.
- **Append-only:** any new append-only table is added to `APPEND_ONLY_TABLES`, with its triggers and grants.

**K2: Table registry (#141 owns).**
- `lib/storage/tables.js` (new) lists every authority table with:
  - its primary key
  - its copy order column
  - whether it is append-only
  - its hash-chain verifier, where it has one
- **The migration tool refuses** to run if the SQLite source contains a table missing from the registry, so no table can be skipped silently.
- **Integration:** #140 and #139 do **not** edit the registry. Claude adds their tables at integration, with copy and verify tests.

**K3: Proposal base version (#34 owns; #139 persists it).**
- **Recording:** when an approval action is created, it records `baseVersion` (`{ collection, id, updatedAt }`) for every record it changes. A new record has `{ id: null }`.
- **Checking:** approving compares it **inside** the save transaction. On a mismatch, nothing is saved and the action ends `conflict`, audited as `approval.conflict` with no field values.
- **Durability:** #139 stores the whole action, so `baseVersion` survives a restart.

**K4: The revert and restore path.**
- **#90 owns `store.revertChange`:**
  - It refuses to delete a patient that visits still reference.
  - It refuses to delete a visit with medications, unless the operator passes `--remove-prescriptions --reason`, which is audited as `visit.revert_prescription_removed`. This uses the same reason rules as #53's `--force-prescription`.
- **#140 owns where snapshots live** (`lib/backups.js` storage only). The restore and revert decision logic is unchanged.

**K5: Durable state.**
- **What #139 makes durable:**
  - `lib/staffOidc.js` states and sessions
  - `lib/sessionRegistry.js`
  - `lib/pendingStore.js`
  - the `lib/approvalGate.js` `actions` map
  - `lib/integrationProposals.js` outcomes
  - `lib/rateLimiter.js` windows
- **How:** each one goes behind a small store interface backed by the authority. Every row has `expires_at`, and one sweep job removes expired rows. OIDC nonces and PKCE verifiers are stored **hashed** (state lookup) or as data that is useless on its own.
- **Approvals and shutdown:** approvals no longer cancel at shutdown (`cancelAll`). A restart keeps them pending until they expire.

## Stories

### #90 Bug: revert must not orphan visits or drop prescriptions (Claude A, 2 pts)
**What to build:**
- The K4 rules for #90.
- **The decision, which goes in `converge.md` and the runbook:** reverting a patient creation while visits reference that patient is **always refused**. There is no cascade, because there is no safe archive target for live visits. The operator must revert or reassign the visits first.
- **The flag:** `--remove-prescriptions` requires `--reason` (10 to 500 characters). It is audited, and it keeps the removed entries in the protected revision history.

**Tests:**
- Reverting a patient creation that has visits is refused, and nothing changes.
- Reverting a visit with medications without the flag is refused.
- With the flag, the revert is audited.
- Reverting a visit with no medications works as before.

**Files:** `lib/store.js` (`revertChange` only), `scripts/restore.js` (arguments), `lib/backups.js` (the `revertChange` pass-through only), `docs/devops/production-runbook.md` (recovery section), tests.

### #34 Bug: stale proposals conflict instead of overwriting (Claude B, 3 pts)
**What to build:**
- K3 for patient and visit proposals: the chat agent path, upload confirmations that go through approval, and the MCP integration path (`lib/integrationProposals.js`).
- **The approval card** shows "This record changed since the proposal; review the current record" for a `conflict`.
- **The agent** is told the outcome.

**Tests:** the issue's reproduction is a concurrent edit followed by approve. It must give `conflict`, and the newer edit must survive. Also test:
- Approving with no edit in between saves as before.
- A new-record proposal still saves.
- The MCP path gives the same conflict.

**Files:** `lib/approvalGate.js`, `lib/store.js` (the `commitChangeIn` version check only), `lib/integrationProposals.js`, `lib/tools.js` (outcome text only), `public/app.js` (conflict message only), tests.

### #140 DB-07: Snapshots, archive state and alerts in the database (Claude C, 5 pts)
Implement the issue (`gh issue view 140`).

**What to build:**
- **Snapshots:**
  - A `snapshots` table holds the gzip-compressed JSON body (`BLOB` on SQLite, `bytea` on PostgreSQL), plus the trigger, `created_at`, counts and a SHA-256 of the body.
  - `lib/backups.js` stores and reads snapshots through new port operations. The #80 retention rules are unchanged: scheduled snapshots by age, safety snapshots by count, the overall cap, and quarantine of bad content.
  - Existing snapshot **files** are imported into the table on first start. They are verified by hash, then renamed `.imported`, never deleted.
- **Archive state:** the checkpoint, pending body and lock move to `archive_checkpoints`, with a database lock. On SQLite that is a lease row; on PostgreSQL, `pg_advisory_lock`.
- **Alerts:** they go to an `alerts` outbox table. Webhook delivery stays optional.
- **CLI:** `npm run restore -- list|restore|revert` and `scripts/archive.js` work on both adapters.

**Files:** `lib/backups.js` (storage only, K4), `lib/archive/checkpoint.js`, `lib/archive/alerts.js`, `scripts/archive.js` (wiring), `lib/storage/sqliteAuthority.js` (DDL and operations), `lib/storage/postgresAuthority.js` (operations), `lib/storage/migrations/pg/002-snapshots-archive-alerts.sql`, `lib/storage/authorityPort.js`, `test/storage-contract/authority.test.js`, `docs/devops/production-runbook.md` (backups and archive sections), tests.

### #139 DB-06: Durable session and workflow state (Claude D, 8 pts)
Implement the issue (`gh issue view 139`) through K5.

**What to build:**
- **Tables:** `oidc_states`, `staff_sessions`, `chat_sessions`, `pending_intakes`, `pending_approvals` (the whole action as JSON, including `baseVersion` from K3) and `proposal_outcomes`. These go on both adapters.
- **Rate limits:** `rate_windows` (`UNLOGGED` on PostgreSQL), with atomic upserts.
- **Sweep:** one expiry sweep runs on the existing recovery interval.
- **Restart behaviour:**
  - Sessions and pending approvals survive a restart.
  - A pending upload stays single-use across processes.
  - OIDC state is single-use: a replayed callback is refused, even on another replica.
- **Two-replica test:** an e2e test runs two app processes on one PostgreSQL. A sign-in or session from one is valid on the other, and rate limits are shared.
- **Docs:** remove the "one web replica" limitation from `docs/security/aud-001-oidc-setup.md`.

> **#34 is built in parallel and adds `baseVersion` to approval actions (K3).** Persist the action object generically, as JSON, so any field it carries survives. Claude merges #34 first.

**Files:** `lib/staffOidc.js`, `lib/sessionRegistry.js`, `lib/pendingStore.js`, `lib/approvalGate.js` (the `actions` storage only, and removing the shutdown `cancelAll`), `lib/integrationProposals.js` (outcome storage only), `lib/rateLimiter.js`, `server.js` (wiring and sweep), `lib/storage/sqliteAuthority.js`, `lib/storage/postgresAuthority.js`, `lib/storage/migrations/pg/003-durable-state.sql`, `lib/storage/authorityPort.js`, `test/storage-contract/authority.test.js`, `docs/security/aud-001-oidc-setup.md`, tests.

### #141 DB-08: Migration tool and cutover (Claude E, 5 pts)
Implement the issue (`gh issue view 141`) with K2.

**What to build:**
- **Command:** `npm run migrate:sqlite-to-pg -- --from <sqlite file> --to <DATABASE_URL> [--dry-run]` (`scripts/migrate-sqlite-to-pg.js`).
  - It reads the source read-only and never writes to it.
  - It copies every registry table in key order, preserving ids, sequences, timestamps, revision history and hash-chain values exactly.
  - It is resumable and idempotent: per-table progress is kept in the target's meta, and a re-run skips rows already copied after verifying them.
- **Verification** — the run fails, with a value-free report naming the table and check, on any mismatch:
  - per-table row counts
  - per-table SHA-256 of canonical rows
  - full verification of the audit, agent-message and controlled-substance chains on the target
  - `clinic_id` binding equality
  - optionally, an archive `verify` when an archive config is given
- **Refusals:**
  - an unknown table (K2)
  - a non-empty target that belongs to another clinic
  - a target schema older than the source
- **Runbook:** a cutover section covering stop the service, take a final snapshot, migrate, verify, switch `VET_STORAGE`, run the smoke test (`scripts/smoke-prescription.js`), and reopen. **Rollback** means switching back to the untouched SQLite file before any new writes.

**Tests:** a round trip of a populated SQLite store through the tool to PostgreSQL, then the PostgreSQL authority reads identical data. Also cover:
- a tampered row on the target
- an interrupted run resumed
- the dry run writes nothing
- the unknown-table refusal

**Files:** `lib/storage/tables.js` (new), `scripts/migrate-sqlite-to-pg.js` (new), `package.json` (script), `docs/devops/production-runbook.md` (cutover section), `docs/devops/storage-authority.md`, tests (they need `VET_PG_TEST_URL`; skip clearly without it).

## Integration (Claude)
1. **Review** each branch for bugs and edge cases, and send fixes back to the same worker.
2. **Merge onto `r9/integration`** in the order #90 → #34 → #140 → #139 → #141.
   - Resolve the shared files: `AUTHORITY_TX_METHODS`, the contract suite and the two adapters.
   - After #141, add #140's and #139's tables to `lib/storage/tables.js`, with round-trip tests.
3. **After each merge,** run every suite with PostgreSQL, plus `actionlint` and the audit gate.
4. **Finally:** `test:docker`, `test:archive`, and a full SQLite→PostgreSQL migration of a populated store followed by the app on PostgreSQL.
5. **Results:** fill them in, push, open the PR, wait for CI, merge, and close the five issues with evidence.

## Risks
- **Three stories add tables to both adapters at once.** Conflicts are confined to known shared files (K1, K2 and the inventory), and the contract suite runs every operation on both.
- **Durable approvals (#139) change shutdown behaviour.** Pending approvals now survive restarts. That's documented, and tested so that an approval made after a restart still checks K3.
- **The migration tool touches real clinic data.** It is read-only on the source, verified on the target, and refuses on any mismatch. The cutover runbook keeps the SQLite file untouched for rollback.

## Results
All five stories were built in parallel by Claude developer workers, test-first, each with an SDD folder under `specs/`. Claude (coordinator) validated each branch by running the suites with PostgreSQL and reviewing the code, then merged onto `r9/integration` in the order #90 → #34 → #140 → #139 → #141. Round 7 (PR #150) was merged into this branch partway through. Several workers paused at the Claude usage limit and resumed in their own worktrees after it reset.

| Check (merged branch) | Result |
|---|---|
| `npm test` with PostgreSQL 16 | 1205/1205, plus 1 todo (#131); 0 skipped |
| Clinical eval replay | 36/36 (capture 100%, safety 100%) |
| Rx eval replay | 24/24 |
| Browser suite (serial) | 39/39 |
| `npm run test:archive` | 16/16 |
| `npm run test:docker` | 25/25 |
| `actionlint` and audit gate | clean, pass |

**Integration work by Claude**
- **#139 over #34:** #139 rebuilt the approval gate around durable storage. I put #34 back into that structure:
  - `baseVersion` is computed when a proposal is made and stored with the action.
  - It is passed *last* in `withRuntime`'s apply context, so an action rebuilt from its stored row after a restart is still version-checked.
  - MCP proposals report a `conflict` status on both the result path and the settlement-listener path. The listener read only the workflow terminal, which is `failed` by design, so a conflict would have shown as a failure.
- **#141 table registry:**
  - Added #140's `snapshots`, `archive_checkpoints` and `alerts`, #139's six state tables and `rate_windows`.
  - Binary columns now use PostgreSQL's hex text form and booleans use true/false, so checksums match across both databases.
  - The shared migration fixture writes a row to every new table, including binary bodies with a zero byte, and the round trip verifies counts and checksums for all of them.
- **Shared storage files:** resolved the overlaps in the port inventory, both adapters, the contract suite and the migration-number test. I restored a closing brace lost where two adapter blocks met.
- **Tests from #34 and #76:** they now await the gate's `list` and the bridge's `get`, which #139 made async.
- **Docs:**
  - The archive runbook now says archive state and the single-archiver lock live in the database.
  - The production runbook now says rate-limit buckets are shared in the database.

**Decisions made during the round**
- **#34:**
  - A conflict ends the workflow as `failed`, with reason `conflict`, plus a value-free `approval.conflict` audit event. This keeps the workflow vocabulary closed. The HTTP route answers 409 `conflict`.
  - Visit proposals that only append (medications or treatment log) skip the version comparison. Their prescriber, extra-label and controlled-substance checks re-run against the current record, and any other field keeps the full check.
- **#140:** the archive lock is an authority-level `acquireLock`:
  - SQLite uses a fenced lease row with a heartbeat.
  - PostgreSQL uses a session advisory lock.
  - Both adapters are covered by the contract suite.
- **#139:** a durable staff session is re-checked against `VET_STAFF_MEMBERS` on every use, so removing a person also ends their stored sessions. This was added by the developer and reviewed.
- **#90:** reverting a patient creation while visits reference that patient is always refused, with no cascade. Deleting a visit with medications needs `--remove-prescriptions --reason`, which is audited.

**Follow-ups**
- **#151 (Low):** #34's version is the record's `updatedAt`, which has millisecond resolution, so a second edit in the same millisecond could go undetected. The fix is to use the record's revision sequence instead.
- **#131 (Low):** still open, from round 5.

