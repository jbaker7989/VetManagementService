# Feature specification: #180 HA-04, chat and intake survive the loss of a replica

**Issue:** [#180](https://github.com/jbaker7989/VetManagementService/issues/180) · **Type:** deterministic · **Priority:** P1 · **Points:** 8 · **Feature:** #170 HA-001 · **Depends on:** #178 HA-02 (closed)
**Base:** `397714a920df3404a85d5dd68721f232e0079c53` · **Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-16.md` (#180 section)

## User story

As front-desk staff, I want my conversation with the clinic agent to continue if the server handling it restarts, and never to run two turns at once.

## Acceptance criteria (live GitHub issue, IDs added; plan detail in the sub-bullets)

- **AC1.** The one-turn-at-a-time lock (MA-29, `lib/turnLocks.js`) is a database lease, so two replicas cannot run turns for the same session.
  - AC1.1 The production turn lock is a session-scoped lease row (`leases`, kind `turn`, key `<context>:<sessionId>`, one per session context; see clarification 6a) decided on the transaction clock (`t.now()`, the database clock on PostgreSQL, #178), with an owner/fence and renewal.
  - AC1.2 The lease is acquired before any turn state is mutated (turn audit event, run, transcript), and only when the session row exists, is unexpired and belongs to the caller (ownership checked in the same write transaction).
  - AC1.3 Stale workers are fenced at writes: the transcript writes and the approval gate's proposal insert commit only while the exact owner/fence still holds a live lease, checked inside the same write transaction; a lost lease aborts the running model turn; proposals committed under a valid lease are kept.
  - AC1.4 The lease is released on every normal exit path (success, model error, client disconnect); a late release after expiry or takeover changes nothing.
  - AC1.5 The existing busy response is preserved: `409 { code: "SESSION_BUSY" }`, recorded as a `conflict` denial.
- **AC2.** The load balancer uses session affinity; when the owning replica is gone, another replica rebuilds the model session from a durable, redacted transcript of that session and says so in the chat.
  - AC2.1 The multi-replica proxy definition routes by session (`X-Vet-Session` header sent by the browser), and routes around an unavailable replica only when the request could not be sent (no duplicate POST).
  - AC2.2 A replica with no live model session for a session that has a transcript rebuilds it through the normal entry point (`getSession`) and prefixes the first turn with a fixed, bounded recovery context built from the transcript and the session's still-pending approvals.
  - AC2.3 Staff see a stable notice (`{ type: "notice", code: "SESSION_RECOVERED" }`) in the chat stream, rendered by the browser.
  - AC2.4 Only typed, allowlisted context is persisted (counts, outcomes, allowlisted tool names; no free text at all); the documentation says how the next turn behaves when earlier context was redacted or incomplete (interrupted turn, upload contents, truncation).
- **AC3.** The transcript has a retention period and is covered by the audit read rules.
  - AC3.1 Documented payload (schema v1), retention window (`VET_TRANSCRIPT_RETENTION_MS`, default 1 h, refreshed per turn), and expiry (rows are never returned after expiry and the existing expired-state sweep removes them).
  - AC3.2 Reads are scoped to the clinic's authority and the owning session (`owner` must match); a recovery read commits an audit event (`agent_session.recovered`, value-free) before any recovered text is streamed, and is refused (503) when the audit cannot be recorded.
  - AC3.3 Old sessions without a transcript start fresh without a notice; message size and transcript size are bounded (staff message chars by the route; 40 entries and 8 KiB per row). Expired turn lease rows are swept too.
  - AC3.4 The documentation records how this updates DB-001's "chat transcripts are not kept" decision.
- **AC4.** A test kills the replica mid-conversation; the next message is answered by another replica without losing pending approvals.
  - Two server processes over a disposable PostgreSQL and a deterministic stub model; a pending approval created through the normal chat workflow; the owner is killed; the next message goes through routing to the survivor and gets the recovery notice; the approval is still listed and approvable once; no duplicate turn or proposal.

## Clarifications (Spec Kit clarify)

1. *Which table holds the transcript?* A new durable-state table `chat_transcripts` (same shape as `chat_sessions`), so it inherits clinic scoping, owner matching, expiry and the sweep. PostgreSQL needs migration `007-chat-transcripts.sql` (number reserved for #180 by the plan); SQLite creates the table at open (`CREATE TABLE IF NOT EXISTS`).
2. *Does the turn lease need a schema change?* No. `leases` has no kind constraint; `turn` is added to `LEASE_KINDS`.
3. *What decides "no live owner"?* The serving process: it has not hosted this session's model session (process-local map, pruned at the idle TTL). A process that restarts, or a survivor that never served the session, has no live session. The turn lease guarantees no other process is mid-turn.
4. *What if the dead owner's lease is still live?* The survivor answers the existing busy response until the lease expires (`VET_TURN_LEASE_MS`, default 30 s, renewed every third of it). Then it takes the lease with a higher fence.
5. *Which approvals survive?* All of them: pending approvals are already durable (#139). Recovery lists the session's pending approvals (tool and id only) into the context, so the model does not propose them again; approval decisions keep using the existing routes.
6. *What is "redacted"?* Revised after review: pattern redaction (contacts, tokens) cannot remove names or clinical descriptions from free text, so **no free text is stored**. The handover keeps typed counts, outcomes and allowlisted tool names only; the recovery note is server-written and contains no historic text, so nothing earlier can read as a fresh staff instruction. Staff are told the earlier messages were not carried over.
6a. *Chat and intake contention?* Review asked whether they should share one lease per session. Tried: it broke the accepted MA-29 behavior (`test/ma-agent-safety.test.js` "a chat turn does not block an upload in the same session") and would block text intake for the whole approval wait of a chat turn. The coordinator did not answer, so the worker decided: **one lease per session context** (`chat:<id>`, `intake:<id>`). The contexts share no turn state (separate model sessions, transcripts; approvals are durable and capped). Same-context turns are exclusive across replicas; mixed contexts run in parallel by design.
6b. *Fencing on PostgreSQL?* Every write transaction takes `LOCK TABLE chain_heads IN EXCLUSIVE MODE` first, so a fenced side effect and a takeover are serialized; a two-client barrier test checks it.
6c. *Cleanup?* The process-local hosted-turn map is pruned by a timer at the idle TTL and capped; expired turn lease rows and transcripts are deleted by the expired-state sweep.
7. *Who can read a transcript?* Only the server's own recovery path for the authenticated owner of an active session; there is no read API. The read is audited.
8. *Does this change #245's operational log sink?* No. #245 owns `lib/httpAudit.js`/log allowlists; #180 uses existing metadata keys (`source`, `recordCount`) only and does not edit `lib/agentSession.js`.

## Requirements checklist (Spec Kit checklist)

- [x] Every live AC is copied verbatim with an ID; plan sub-requirements are numbered under it.
- [x] Each AC maps to at least one unit, integration or E2E test in `tasks.md`.
- [x] Clock: lease and expiry decisions use the transaction clock; app-clock skew is tested.
- [x] Failure paths: competing turns, expiry, late release, fenced write, disconnect, audit unavailable, missing transcript.
- [x] Privacy: no free text at all (messages, replies, uploads, tool args) in the transcript or the audit metadata; synthetic data only.
- [x] Bounds: entry count and total bytes; hosted-turn map size; lease and transcript rows swept.
- [x] Compatibility: sessions created before #180 (no transcript) still work; SQLite single-host path unchanged in behavior.
- [x] Migration number 007 (reserved); grants re-applied by the runner; copy registry (`lib/storage/tables.js`) includes the table.
- [x] Docs: transcript policy, retention, DB-001 update, proxy affinity.

## Out of scope

Operational tool log allowlist (#245), legacy import (#209), prescription corrections (#196), metrics delegation (#236), changes to `lib/agentSession.js`.
