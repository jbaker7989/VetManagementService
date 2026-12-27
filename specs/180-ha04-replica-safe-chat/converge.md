# Converge: #180 HA-04

Implementation checked against `spec.md` and `plan.md` after the green runs (`evidence/green.log`).

## Acceptance criteria

| AC | Status | Evidence |
| --- | --- | --- |
| AC1.1 database lease on the transaction clock, owner/fence, renewal | Met | unit: decision and skewed app clock; integration: SQLite + PostgreSQL contention, renewal past one TTL |
| AC1.2 acquire before turn state, ownership checked in the transaction | Met | unit + integration (`SESSION_UNAVAILABLE` for another owner or a missing session); `server.js` takes the lease before any audit event, run or transcript write |
| AC1.3 stale workers fenced at writes, lost lease aborts the turn | Met | transcript writes and the proposal insert are fenced in their own transaction; integration barrier test: a stale turn waking after takeover stores no proposal (`turn_fenced`) and the proposal from its valid lease stays; PostgreSQL two-client barrier: side effect and takeover ordered |
| AC1.4 release on all normal exits, late release a no-op | Met | unit + integration; the refused (503) recovery released its lease; the route awaits release before ending the stream |
| AC1.5 busy response preserved | Met | integration (same-context retry) and e2e (survivor answers 409 `SESSION_BUSY` while the dead turn's lease lives); MA-29 suite unchanged |
| AC2.1 affinity + safe failover in the load balancer definition | Met | `deploy/replicas-proxy.conf`, parsed by `nginx -t` and run in real nginx in the e2e: sticky by `X-Vet-Session`, headerless first turn answered, failover to the survivor, killed POST not replayed, replacement replica gets its sessions back |
| AC2.2 rebuild through the normal entry point | Met | `getSession` + server-written handover note; integration and e2e |
| AC2.3 stable staff notice | Met | `{ type: "notice", code: "SESSION_RECOVERED" }` streamed before the answer; rendered by `public/app.js` (`addNotice`) |
| AC2.4 typed, approved context only; documented incomplete-context behavior | Met (design revised) | no free text stored; unit test with synthetic clinical text and reply; `docs/devops/chat-transcripts.md` "Recovery" |
| AC3.1 payload, retention, expiry/sweep documented | Met | docs; integration: expired transcript unreadable and swept; expired turn lease rows swept |
| AC3.2 clinic/owner scoped reads, audited read | Met | integration: other owner and other context read nothing; `agent_session.recovered` committed first, value free; 503 and no model call when it cannot be recorded |
| AC3.3 old sessions without transcripts, size bounds | Met | integration (fresh start, no notice); unit bounds (40 entries, 8 KiB) |
| AC3.4 DB-001 decision updated | Met | `feature-postgresql-storage.md` open question marked decided; docs section "How this updates DB-001" |
| AC4 kill a replica mid-conversation, next message answered elsewhere, approvals intact | Met | `test/ha04-replica-chat-e2e.test.js` (PostgreSQL 16 + nginx + two `server.js`) |

## Decisions recorded during convergence

1. **No free text in the transcript.** The first design stored redacted text. Review showed contact and token patterns cannot remove names or clinical descriptions, so the handover keeps only typed counts, outcomes and allowlisted tool names. Staff are told to repeat what the assistant needs.
2. **One lease per session context.** Review asked for one lease per session across chat and intake. Tried: it broke accepted MA-29 behavior (`test/ma-agent-safety.test.js:286`) and would block text intake for a chat turn's whole approval wait. The coordinator stopped without answering, so the worker chose per-context keys (`chat:<id>`, `intake:<id>`). Same-context turns are exclusive across replicas; chat and intake run in parallel as before.
3. **PostgreSQL ordering.** The fence read needs no extra row lock: every write transaction already takes `LOCK TABLE chain_heads IN EXCLUSIVE MODE`, which serializes a fenced side effect and a takeover. The two-client barrier test passes. A mutation that removed that writer lock did not pass but hung until the 200 s timeout, so it is not a clean red for this test.
4. **Ownership check in the lease** compares the owner only; expiry is left to the session registry's own clock (already enforced by `activeSession`).
5. **Workflow audit events of a stale turn** (tool start, run end) are still appended as evidence of the attempt; only clinical and approval side effects are fenced.

## Open items and follow-ups

- The operational `tool_call` log line (`lib/audit.js`) prints tool arguments, including synthetic patient names, as the e2e output showed. That is #245's defect and its own story; the #180 e2e checks only connection details in logs.
- A survivor answers busy for up to `VET_TURN_LEASE_MS` (default 30 s) after the owning replica dies mid-turn. This is documented and is by design.
- The hosted-turn map is pruned by a timer and capped, not tied to `lib/agentSession.js` idle disposal (not edited, by #245 coordination); both use `IDLE_TTL_MS`.
- The e2e needs `VET_PG_TEST_URL`, Docker and openssl; it skips otherwise. CI coverage depends on the CI job providing them.
- Browser suite (`npm run test:browser`) not run in this worktree; the UI change is a header and a notice renderer.
