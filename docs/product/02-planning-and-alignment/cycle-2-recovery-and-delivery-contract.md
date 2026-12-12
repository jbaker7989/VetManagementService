# Cycle 2 completion contract: MCP recovery and delivery claim

Status: required remaining #17 implementation after independent review 28ada72. #17 and #25 remain open; #19 has no review defect. No final cycle-two completion claim yet.

## Requirements and architecture

The five fixes in 28ada72 are integrated. Close the remaining MCP SIGKILL and multiprocess delivery gaps before final Codex gates. Preserve all prior identity, redaction, protocol, recovery and idempotency acceptance criteria.

MCP liveness must be persisted independently of one process's memory. Use a datastore lease/heartbeat with an unguessable owner ID, finite expiry and fencing/revalidation, behind the existing authority port. A killed MCP run must become recoverable after its lease expires; a concurrently active MCP run must remain open. Do not infer remote liveness from a local PID. Recovery must compare/claim the expired lease atomically so a concurrent heartbeat cannot race a terminal decision. A process that resumes after its lease is fenced must stop serving or start a new safe run; it cannot continue writes under an already terminated run. Explain exact expiry behavior and clock assumptions. Use injectable short lease timings for real-process tests, retaining safe documented production defaults.

Recovery progress must be per source or otherwise retain all skipped sources/runs. A chat/intake recovery must not advance a global checkpoint past MCP work that it does not own. Scan/resource caps and repeated recovery must preserve eventual progress and terminal dedupe. An operator normal CLI or MCP restart entry must recover expired MCP runs with a trusted system principal; no fabricated end result after a crash.

Delivery attempt ownership must be claimed in the datastore in one transaction across processes. Replaying an identical audit start is not an exclusive claim. A losing process must not call the transport. Scope operation/attempt identity, owner and expiry so crash recovery records unknown before any safe retry; partial retries send only unresolved recipients. Preserve per-recipient provider idempotency keys as defense for crash-unknown side effects. Do not claim exactly-once external delivery from a local lease alone. No real transport or external communication is authorized; use deterministic synthetic transport behind the real claim boundary.

Storage changes may add an additive lease/claim table and explicit port methods. Document migration/schema version, rollback retaining events and claims, clinic scoping, safe error codes, finite busy/lease timeouts and bounded sweeps. Do not weaken audit append semantics or expose protected payloads in lease metadata. Runtime callers use trusted owner/run context only.

## Ownership and tests first

Claude review/fix worker owns the required workflow/MCP/outbox changes and may extend lib/store.js and lib/storage/authorityPort.js/sqliteAuthority.js with coordinated lease/claim operations. No other active development lane edits them. Codex integrates and independently executes tests; no production fixes by Codex.

Before implementation, update specs/006-aud-workflows with the exact chosen lease/claim interface, state transitions, rollback and failure/clock/resource rules. Add failing behavior tests and capture expected RED, then implement:

- Unit: lease/fencing and delivery claim/unknown-state decisions.
- Real integration: multiple actual processes share SQLite; one attempt owner calls a durable synthetic transport witness, and losing contenders do not. SIGKILL after claim leaves an unknown outcome, recover/retry remains explicit and deduped.
- Normal MCP E2E: SDK stdio run remains alive while heartbeats renew; SIGKILL it, let a real short lease expire, run normal recovery/restart, then inspect one durable run end and no accidental closure of another live connection.
- Recovery across sources and expired-versus-renew races must be covered. Retry recovery cannot duplicate terminals or permanently skip an open run.

Use real SQLite/sockets/processes; no skipped or mocked substitute for these claims. Tests may inject timing but cannot fake the essential persistence/transport-claim boundary. Record named AC map, RED/GREEN commands/counts/logs and exact tested SHA in the independent review and converge artifacts. Keep prior six review regressions green. Full Codex Node/Docker/browser gates follow integration; independent final Claude verification must assess remaining risks honestly.
