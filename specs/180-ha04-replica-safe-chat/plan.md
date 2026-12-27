# Implementation plan: #180 HA-04

## Technical context

Node 24, Express 5, the clinic storage authority (SQLite or PostgreSQL 16) behind `lib/storage/authorityPort.js`. Leases (`lib/leases.js`, `leases` table) already carry owner/fence/expiry decided on `t.now()` (#178). Durable state (`lib/durableState.js`) already stores chat sessions, pending approvals and pending uploads with owner matching and expiry (#139). Chat and intake turns run in `server.js` `POST /api/chat` and `POST /api/upload` (text intake). The model session is process-local (`lib/agentSession.js`, not edited here).

## Design

### 1. Turn lease (`lib/turnLeases.js`, AC1)

- `createTurnLeases({ authority, ttlMs, timers })` → `acquire(context, sessionId, { owner })` resolves a handle or `null` (busy). Key `<context>:<sessionId>` (per context, preserving MA-29; see spec clarification 6a).
- One write transaction: read the `chat_sessions` row on the transaction clock and refuse (`SESSION_UNAVAILABLE`, 403 via the route) unless it is live and owned by `owner`; read `leases(turn, <context>:<sessionId>)`; `decideTurnLease(row, now)` is `busy` while live, else `claim` with `fence + 1` and `expiresAt = now + ttlMs`.
- The handle renews every `ttlMs / 3` (one write each; holds() on the transaction clock). A failed or fenced renewal marks the handle `lost` and fires `onLost` (the route aborts the model turn).
- `fence(t)` asserts the handle still holds the lease inside a caller's write transaction (transcript writes). `release()` is idempotent and changes the row only while the handle still holds it (a late release after takeover is a no-op).
- Without an authority (injected test doubles, eval runs) the route keeps the in-memory `createTurnLocks()`, now behind the same async interface.
- `VET_TURN_LEASE_MS` (50 to 600000, `leaseMsFrom`), default 30000.

### 2. Transcript (`lib/chatTranscripts.js`, AC2, AC3)

- Durable-state table `chat_transcripts` (STATE_TABLES, `lib/storage/tables.js`, SQLite `CREATE TABLE IF NOT EXISTS`, PostgreSQL migration `007-chat-transcripts.sql`).
- Row: `id = <context>:<sessionId>`, `owner` = session owner, `expiresAt = tx time + retention`, `data = { v: 1, turn, entries, omitted }`.
- Entry allowlist (applied on write and on read): `{ kind: "staff", turn, chars }`, `{ kind: "upload", turn, chars }`, `{ kind: "assistant", turn, outcome: "done" | "error", tools }`. No text (revised after review: the earlier redacted-text design could not remove names or clinical values). At most 40 entries and 8 KiB of JSON; the oldest are dropped first and counted in `omitted`.
- Proposals: `bindTurnFence(run, handle)`; `approvalGate.propose` passes `turnFenceOf(run)` to `pendingStore.add` → `durableState.addCapped({ guard })`, checked inside the insert transaction.
- Writes go through `appendTurn(handle, …)` inside one authority write that also fences the turn lease. The staff entry is written when the turn starts (so a killed owner still leaves it), the assistant entry when it ends.
- `recoveryContext({ transcript, sinceTurn, pending })` → a fixed server note (counts, outcomes, interrupted turn, omissions, pending approvals by tool and id), no historic text.

### 3. Server wiring (`server.js`, AC1, AC2, AC3)

- Turn lock: `createTurnLeases` when the store has an authority, else `createTurnLocks`; `acquire` awaited; busy → existing 409.
- `hosted` map (process-local): `<context>:<sessionId>` → last turn this process served, pruned at `IDLE_TTL_MS`.
- Per turn: read the transcript (owner-scoped). When `transcript.turn > hosted turn`, it is a recovery: commit `agent_session.recovered` (source, `recordCount`) first (503 if it cannot be recorded), stream the `notice` event after `session`, and prompt with `recoveryContext + message`.
- Transcript writes are best-effort for the answer (a failure is logged with a closed code) but fenced: a stale worker never writes.
- `RECOVERY_NOTICE` and `SESSION_RECOVERED` are exported constants.

### 4. Routing (`deploy/replicas-proxy.conf`, `public/app.js`, AC2)

- Nginx upstream `hash $vet_affinity consistent` where `$vet_affinity` is `X-Vet-Session` or, when absent, `$request_id`; `max_fails=1 fail_timeout=10s`; `proxy_next_upstream error timeout` with `proxy_next_upstream_tries 2` and no `non_idempotent` (a POST that reached a replica is never re-sent).
- `public/app.js` sends `X-Vet-Session` on every stream request and renders `notice` events.
- The E2E runs the shipped file in a real nginx container (`nginx -t` first; only upstream addresses rewritten) in front of two `server.js` replicas (revised after review; no test-only router).

### 5. Docs

`docs/devops/chat-transcripts.md` (payload, bounds, redaction, retention and sweep, read and audit rules, recovery behavior, DB-001 update); links from `storage-authority.md` and the DB-001 open question; HA ADR story row.

## Spec Kit analysis (consistency check before implementation)

| Check | Result |
|---|---|
| Every AC/sub-AC has a design element | AC1.1–1.5 → §1, §3; AC2.1 → §4; AC2.2–2.4 → §2, §3; AC3.1–3.4 → §2, §5; AC4 → E2E |
| Every AC has a test level | see `tasks.md` test map; AC4 is E2E only by definition |
| Conflicts with other round-16 stories | No `lib/agentSession.js` or `lib/httpAudit.js` edits (#245); migration 007 reserved for #180; `server.js` edits limited to the chat/intake turn section and app construction |
| Clock | All lease and transcript expiry decisions on `t.now()` |
| Privacy | Transcript allowlist + redaction; audit metadata uses existing closed keys only |
| Risk | A survivor answers busy for up to one lease TTL after the owner dies (documented; E2E uses a short TTL) |
| Risk | Stale in-memory model session on a replica that served earlier turns: handled by `sinceTurn` (only newer turns are added as context) |

No unresolved inconsistencies; implementation may start.
