# Chat and intake after a replica is lost (HA-04, #180)

This page covers what lets a staff conversation with the clinic agent survive the loss of the replica serving it. That means the turn lease, the conversation handover (the "transcript"), proxy affinity, and what staff and the model see after a move.

## One turn per session: the turn lease

- A chat or text-intake turn first takes the session's lease for that context: a row in `leases` with kind `turn` and key `<context>:<sessionId>`. Two turns of the same context never run at once on any replica. A session's chat and text intake keep separate leases, as MA-29 decided. They have separate model sessions, transcripts and turns, and a chat turn can stay open for minutes while a proposal waits for staff, so it does not block intake.
- The lease is decided on the transaction clock (`t.now()`). On PostgreSQL that is the database clock (#178), so skewed host clocks do not matter. Acquiring checks, in the same transaction, that the chat session is live and belongs to the caller.
- While the turn runs, the lease is renewed every third of `VET_TURN_LEASE_MS` (default 30000; allowed range 50 to 600000). If a renewal finds the lease lost, the model turn is aborted.
- Every durable side effect of the turn is fenced by the lease, inside its own write transaction:
  - the transcript writes;
  - the approval gate's insert of a proposed change (`lib/turnLeases.js` `bindTurnFence` → `lib/approvalGate.js`).
  A stale turn that wakes after another replica took the session over stores nothing (`turn_fenced`). Proposals stored while it still held the lease stay pending.
- Workflow audit events of a stale turn (tool start, run end) are still appended. They record what that worker attempted and are evidence, not clinical changes.
- On PostgreSQL every write transaction first takes `LOCK TABLE chain_heads IN EXCLUSIVE MODE`. That serializes a fenced side effect against a takeover of the same lease (`test/ha04-replica-chat-integration.test.js`). SQLite has a single writer.
- Release is idempotent. A late release after expiry or takeover changes nothing.
- While a lease is live, other requests for the session get the existing `409 SESSION_BUSY`. When a replica dies mid-turn, its lease expires within one `VET_TURN_LEASE_MS` without renewals. Until then, the survivor answers busy.
- Expired turn lease rows are deleted by the expired-state sweep (`sweepState`), so abandoned sessions leave nothing behind.

## The conversation handover ("transcript")

**Payload (schema v1, `lib/chatTranscripts.js`).** The handover is a typed record of the conversation's *shape*. It never stores the words. It lives in the durable-state table `chat_transcripts` (PostgreSQL migration `007-chat-transcripts.sql`; SQLite creates the table at open):

| Field | Content |
| --- | --- |
| `id` | `<context>:<sessionId>` (`chat` and `intake` have separate rows) |
| `owner` | the chat session's owner (the same string as `chat_sessions`) |
| `data.turn` | the number of turns started |
| `data.entries[]` | `{ kind: "staff", turn, chars }`, `{ kind: "upload", turn, chars }`, `{ kind: "assistant", turn, outcome: "done" \| "error", tools: [...] }` |
| `data.omitted` | entries dropped by the bounds or by the allowlist |
| `expires_at` | the retention deadline |

Tool names come from the closed audit vocabulary (`METADATA_TOOLS`).

**What is never stored:** staff message text, model replies, upload contents, tool arguments and results, record values, contact details and credentials. Pattern-based redaction cannot reliably remove names or clinical descriptions from free text, so free text is not kept at all. The allowlist is applied again on read: unknown kinds, fields or versions are dropped and counted.

**Bounds:** at most 40 entries and 8 KiB of JSON per row; the oldest entries are dropped first. Staff messages are still limited to 4000 characters by the chat route.

**Retention:** `VET_TRANSCRIPT_RETENTION_MS` (default 3600000, the chat session idle TTL; allowed range 60000 to 86400000), counted from the row's last write on the transaction clock. Expired rows are never returned. The scheduled expired-state sweep deletes them with the other durable-state rows.

**Reads:** there is no read API. The only reader is the chat or intake route, for the authenticated owner of an active session, in the clinic's own authority. A recovery read commits a value-free `agent_session.recovered` audit event (`source`, `recordCount`) before anything recovered reaches the model or the stream. If that event cannot be recorded, the request fails with 503 and nothing is streamed. Reads of the audit trail follow the existing audit-read rules (`lib/auditHistory.js`).

## Recovery: what the next turn does

A replica serving a session whose newest turns it did not host rebuilds the model session through the normal entry point (`getSession`). That covers a survivor, a restarted process, and a replacement replica. The first prompt is prefixed with a server-written note, `[Server note: conversation handover] … [End of server note]`, followed by `Staff message:` and the new message. The note lists:

- how many turns happened and how many older entries were omitted;
- each listed turn's request kind and length, and how it ended (answered, with tool names; failed; or **interrupted before it finished**, when the owner died mid-turn);
- the session's still-pending approvals, by tool and id, read from the durable approval store, with an instruction not to propose them again;
- an instruction to ask staff to repeat anything it needs. The note says it is written by the server and is not a staff instruction.

The note contains no earlier free text, so nothing historic can reach the model as if it were a fresh staff instruction. Staff see a stable notice in the chat (`{ type: "notice", code: "SESSION_RECOVERED" }`): *"This conversation moved to another server. The assistant cannot see your earlier messages; repeat any details it still needs. Changes waiting for approval are still in the approvals list."*

Approvals are unaffected by a move: they are durable (#139), any replica lists and decides them, and the approval routes do not depend on the model session.

**Sessions started before #180** have no transcript and start fresh, with no notice. An **upload's contents** are never carried over; staff paste them again if needed. When **entries were dropped** by the bounds, the note says how many.

A replica that served earlier turns but missed newer ones keeps its own model session and receives the note for the newer turns only. The process-local record of hosted turns is pruned on a timer at the model session idle TTL and capped at 10000 entries.

## Affinity at the proxy

`deploy/replicas-proxy.conf` hashes the browser's `X-Vet-Session` header on a consistent ring. Requests without the header are hashed on `$request_id`. Each replica is marked down for `fail_timeout` after a failed connection, and the request moves to the next replica only when it could not be sent (`proxy_next_upstream error timeout`, no `non_idempotent`), so a POST that reached a replica is never replayed. That retry policy is its own include, `deploy/replicas-retry.conf`, mounted at `/etc/nginx/vet/replicas-retry.conf`; the managed replica stack mounts `deploy/replicas-retry-managed.conf` there instead, which adds `http_503` for draining replicas (#286). Affinity is an optimization; correctness comes from the lease and the handover. The E2E (`test/ha04-replica-chat-e2e.test.js`) runs the file in nginx against two real replicas. The replicas stay on `127.0.0.1`; on Linux Docker Engine the nginx container uses `--network host` with loopback upstreams and a loopback listener, and on Docker Desktop it uses `host.docker.internal` (mapped with `host-gateway`) with the TLS port published on `127.0.0.1` only. `VET_HA04_PROXY_NETWORK=host|bridge` overrides the choice (`test/helpers/nginxHostRoute.js`, #260).

## How this updates DB-001

DB-001 ([feature-postgresql-storage.md](../product/02-planning-and-alignment/feature-postgresql-storage.md)) kept chat transcripts out of storage for privacy and left open whether they should become an opt-in, retained, audited record. HA-04 answers it narrowly: **chat text is still not persisted.** What is persisted is the typed, bounded, short-retention handover above: counts, outcomes, allowlisted tool names, owner-scoped, read only by the recovery path, and audited when read. A full persisted conversation history stays out of scope and would need its own decision.
