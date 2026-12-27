# Tasks: #180 HA-04

## Phase 1: Spec Kit
- [x] T1 spec.md (ACs with IDs, clarifications, checklist), plan.md (design + analysis), tasks.md.

## Phase 2: tests first (RED)
- [x] T2 Unit `test/ha04-replica-chat-unit.test.js` (AC1.1, AC1.3, AC1.4, AC2.2, AC2.4, AC3.1, AC3.3): lease decision on the transaction clock with a skewed app clock, one key per session context, stale fence, late release, renewal loss; typed handover keeps no free text (synthetic clinical utterance and reply), entry/byte bounds, unknown kinds dropped on read, server-written recovery note (interrupted turn, omissions, pending approvals, sinceTurn); run-bound fence guards the capped add.
- [x] T3 Integration `test/ha04-replica-chat-integration.test.js` (AC1.1–AC1.5, AC2.2, AC3.1–AC3.3): two real authority clients on one SQLite file and on one PostgreSQL schema contend for a turn lease, ownership refused, expiry takeover, the stale holder's transcript write is fenced and its late release is a no-op; transcript owner scoping, expiry + sweep (transcript and lease rows); PostgreSQL barrier: a fenced side effect and a concurrent takeover are ordered; same-context retry is busy and a mixed-context intake runs alongside the open chat turn (MA-29); a stale turn waking after takeover stores no proposal while the earlier one stays; an app over SQLite answers busy, rebuilds after a simulated restart with the notice and audit event, and refuses recovery when the audit is unavailable; migration 007 applied.
- [x] T4 E2E `test/ha04-replica-chat-e2e.test.js` (AC1.5, AC2.1–AC2.3, AC4): two real `node server.js` processes on one disposable PostgreSQL database, stub model provider, the shipped `deploy/replicas-proxy.conf` in a real nginx container; chat proposes a patient (pending approval), the owner is SIGKILLed, the next message via the router is busy until the lease expires and is then answered by the survivor with `SESSION_RECOVERED`; the approval is listed and approved once; one proposal event, no re-run of the earlier turn; a headerless first turn is answered; affinity is sticky; a replacement replica gets the session back and rebuilds it.
- [x] T5 Record RED output (`evidence/red.log`).

## Phase 3: implementation
- [x] T6 `lib/leases.js` kind `turn`, `decideTurnLease`; `lib/turnLeases.js`; `lib/turnLocks.js` async-compatible.
- [x] T7 `chat_transcripts` in `STATE_TABLES`, `lib/storage/tables.js`, PostgreSQL `007-chat-transcripts.sql`; update the migration-head assertion in `test/batch138142-grants-integration.test.js`.
- [x] T8 `lib/chatTranscripts.js`.
- [x] T9 `server.js` chat and text-intake wiring; settings `VET_TURN_LEASE_MS`, `VET_TRANSCRIPT_RETENTION_MS` (`.env.example` / env docs).
- [x] T10 `deploy/replicas-proxy.conf`, `public/app.js` (header + notice).
- [x] T11 Docs: `docs/devops/chat-transcripts.md`, storage-authority, DB-001 open question, ADR row.

## Phase 4: verification
- [x] T12 GREEN targeted tests + related regressions, with and without `VET_PG_TEST_URL` → `evidence/green.log`.
- [x] T13 `converge.md`.

## Test map
| Level | Test | ACs |
|---|---|---|
| Unit | `ha04-replica-chat-unit` | AC1.1, AC1.3, AC1.4, AC2.2, AC2.4, AC3.1, AC3.3 |
| Integration | `ha04-replica-chat-integration` (SQLite always; PostgreSQL with `VET_PG_TEST_URL`) | AC1.1–AC1.5, AC2.2, AC2.3, AC3.1–AC3.3 |
| End-to-end | `ha04-replica-chat-e2e` (PostgreSQL, `VET_PG_TEST_URL`) | AC1.5, AC2.1–AC2.3, AC4 |
