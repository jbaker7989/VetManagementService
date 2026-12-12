# #17 Agent, MCP and background tracing

Issue https://github.com/jbaker7989/VetManagementService/issues/17. Normative contract: docs/product/02-planning-and-alignment/cycle-2-audit-development-plan.md (read the constitution first).

## Acceptance criteria
- AC1: Run initiation, tool start/outcome, proposal, human decision and committed change share a server runId and a causation chain. The stable executor (`system/agent` for agent sessions, the configured integration for MCP) is the actor. Initiator and reviewer are separate trusted fields. Protected reads commit the actual bounded scope before any data reaches the model or client, and audit outages fail closed.
- AC2: Standalone MCP outcomes are durably captured with no audit bytes, or any other non-protocol output, on stdout. Background snapshot, restart recovery and external delivery intents/outcomes use configured system principals.
- AC3: Approve, reject, expiry, cancellation, tool/agent failure, restart recovery and partial external completion are exercised deterministically without LLM credentials. Unsupported external transports are inventoried and never reported as sent.

## Event vocabulary (additive, closed)
Actions:
- `workflow.run_start`, `workflow.run_end` (requestId = runId)
- `workflow.tool_start`, `workflow.tool_result` (requestId = operationId)
- `workflow.proposal`, `workflow.proposal_terminal` (requestId = proposalId)
- `workflow.recovery`
- `delivery.intent` (requestId = operationId)
- `delivery.attempt`, `delivery.outcome` (requestId = operationId.a<n>)
- `system.snapshot`

New metadata enums:
- tool: list_patients, find_patient, upsert_patient, list_visits, upsert_visit, bulk_intake
- terminal: approved, rejected, expired, cancelled, failed
- delivery: pending, delivered, partial, failed, unknown
- channel: synthetic, email, sms, fax, web

New counts: attempt, deliveredCount, failedCount, checkpointSequence, scannedCount, toolCount.

New reasons: restart, cancelled, shutdown, session_closed, proposal_cap, tool_limit, agent_error, unsupported, unknown_outcome, transport_error.

The approved mutation's requestId is `<proposalId>.apply`; its causation is the HTTP decision event.

## Unsupported external providers (inventory)
No external transport is wired in this deployment: email (SMTP or email API), SMS, fax and outbound web all show `supported:false` in `lib/deliveryOutbox.js` `UNSUPPORTED_DELIVERY_PROVIDERS`. A request for one of these channels is recorded as a denied `delivery.intent` with reason `unsupported`. No outcome is ever recorded for it, and nothing claims an email was sent. `createSyntheticTransport` is a deterministic in-process transport for tests and drills only.

## Completion contract: persisted leases, MCP crash recovery and exclusive delivery claims (review follow-up)
Normative source: docs/product/02-planning-and-alignment/cycle-2-recovery-and-delivery-contract.md. The interface below was fixed BEFORE the RED tests (`test/cycle2-lease.test.js`).

### Storage (additive, authority port)
- Table `leases(kind, lease_key, owner, fence, expires_at, state)`, primary key `(kind, lease_key)`, plus index `(kind, state, expires_at)`. It is created with `CREATE TABLE IF NOT EXISTS` on every open, so existing volumes gain it without a data migration. The meta key `lease_schema_version` = `1`. `storage_schema_version` stays at 1 because events and records are unchanged.
- `kind` ∈ {`run`, `delivery`}. `lease_key` is a token: the runId or the delivery operationId. `owner` is a fresh `crypto.randomUUID()` for each acquisition, held only in the owning process's memory and never accepted from a request. `fence` is a monotonically increasing integer for each key. `state` ∈ {`held`, `released`, `recovered`}. Lease rows carry no clinical, contact or payload data. The clinic is scoped by the volume, since each clinic has its own database file.
- Transaction handle (adapter): `getLease(kind,key)`, `putLease(row)`, `listLeases({kind,state,expiresAtOrBefore,limit})`.
- Store: `leaseTransaction(work)` runs `work(handle)` in ONE `BEGIN IMMEDIATE` write transaction. `handle.now` is the epoch-ms wall clock read once under the write lock. The handle offers:
  - `append(input)`: the same validation, clinic binding and (requestId, action) idempotency as `appendAuditEvent`.
  - `events({requestId, action, afterSequence, limit})`.
  - `lease(kind,key)`.
  - `acquire(kind,key,ttlMs)`: if a held lease has not expired, this throws `LEASE_HELD` (409). Otherwise it takes the lease with `fence+1` and a new owner.
  - `check(lease)`, `renew(lease,ttlMs)`, `release(lease)`: these succeed only while the row has the same owner and fence, is `held`, and `expires_at > now`. Otherwise they throw `LEASE_FENCED` (409).
  - `recover(kind,key)`: if the row is `held` and `expires_at <= now`, it sets `state=recovered` and `fence+1` and returns true. Otherwise it returns false.
  - `expired(kind,limit)`.
- `appendAuditEvent(input, { lease })` and the mutation context's `lease` check the fence in the SAME transaction as the write, so a fenced process can never write under a terminated run. A replay of an already committed request returns the stored result and does not write.
- TTLs must be integers in [50 ms, 10 min]. Error messages are generic and never name an owner, path or clinic.

### State rules and clock
`held` + not expired → live: renewable, and the only state in which the owner may write. `held` + expired → dead: it can no longer be renewed, and recovery or a new claimant may take it atomically. `released` (normal end) and `recovered` (closed by recovery) are terminal for that owner. Expiry is compared under the database write lock using each writer's `Date.now()`. Every process sharing a volume must therefore share a host clock, with skew well below the TTL. A clock that jumps forward only fences a holder early, which is safe: it stops serving. A clock that jumps backward only delays recovery. The production defaults are an MCP run lease of 30 s with a heartbeat every TTL/3, and a delivery lease of 60 s, renewed before each recipient send. `VET_WORKFLOW_LEASE_MS` (MCP) and the constructor `leaseMs` let tests inject short timings.

### MCP run lifecycle
`startRun` acquires the `run` lease and records `workflow.run_start` in one transaction. Every MCP event and mutation is fenced by the lease. A heartbeat renews it. If a renewal or a write reports `LEASE_FENCED`, the process stops serving: it reports a generic tool error and exits non-zero, and it never starts writing under the old run. A normal end records `workflow.run_end` and releases the lease in one transaction. `recoverExpiredRuns({dataStore, actor, limit})` atomically claims each expired `run` lease, and records one `workflow.run_end` (`outcome: failure`, `reason: lease_expired`, caused by the run start) as the trusted recovery system principal, unless an end already exists. A live, renewing lease is never touched. Sweeps are bounded to `limit` (default 100) per pass. MCP startup and the web server (at start and every `VET_RECOVERY_INTERVAL_MS`, default 60 s) both run it. A run end is never fabricated as success.

### Recovery progress per source
`recoverInterruptedWorkflows` records its checkpoint under `target {type: workflow_recovery, id: <sorted sources joined by '.'>}` and reads only its own key. Legacy events without an id count as `chat.intake`. MCP crash recovery is lease-based and does not depend on any scan checkpoint, so chat and intake progress can never hide MCP work.

### Exclusive delivery attempt
`deliver` makes its claim in ONE lease transaction:
1. Append the idempotent intent.
2. If another owner's `delivery` lease is live, return `in_progress` without calling the transport.
3. Record an explicit `unknown` outcome for every attempt left open by a previous owner, after which the lease is no longer live.
4. Plan the remaining recipients.
5. `acquire` the lease.
6. Append the `delivery.attempt`.

Only that owner calls the transport, renewing the fenced lease before each recipient. It records the outcome and releases the lease in one transaction. If it is fenced mid-way, it stops sending and reports `unknown`. A retry after an unknown outcome resends only unresolved recipients, under the stable provider keys `operationId:recipientId`. These keys are the defense against duplicates from a crash with an unknown result. This does NOT guarantee exactly-once external delivery. `recoverUnknown({actor, limit = 100, maxPasses = 10})` is driven by the indexed lease table, never by scanning the audit history. Each pass lists at most `limit` expired `held` delivery leases (oldest expiry first). For each one it atomically recovers the lease and records an unknown outcome for every attempt of that operation that has none (at most 20 attempts are read), all in one transaction. A recovered lease is never listed again, so repeated bounded sweeps make eventual progress without duplicates. `limit` must be in 1..1000 and `maxPasses` in 1..100. It never marks another process's live attempt. An attempt written before leases existed has no lease row, and no production caller ever wrote one. The sweep does not see it: `planDelivery` reports it as `unknown`, and the next `deliver()` of that operation records it unknown before any retry (final review C2F-17-1).

### Rollback
Stop all processes. The previous application ignores the `leases` table, and its events and claims are retained. Nothing is deleted. Rolling back reopens the unrecovered-MCP-run gap and the duplicate-attempt race.
