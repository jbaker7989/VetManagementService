# Tasks #17

- [x] Issue, constitution, dependency gates and ownership contract identified.
- [x] Analyze source and pin concrete tests for AC1/2/3 (analysis.md).
- [x] Add >=3 NEW distinct unit/real-integration/entry-point E2E tests FIRST (15 new tests, 3 files plus a crash-child helper).
- [x] Capture expected RED: `evidence/red.log` (modules missing) and `evidence/red-behavior.log` (interface skeletons, production unchanged). The bug-first failure reproduces MCP `bulk_intake` writing `intake: created patient...` to protocol stdout (SDK client: `Unexpected token 'i', "intake: cr"... is not valid JSON`), and MCP serving a clinic-bound volume anonymously when VET_CLINIC_ID is missing.
- [x] Implement the full ACs and the cycle-2 plan edge cases.
- [x] Record focused GREEN, exact commands, counts, logs and limits (converge.md).
- [x] Reconcile clarify, checklist, analyze and converge.
- [ ] Codex integrated/full relevant suites pass (coordinator).
- [ ] Done evidence, then the independent Claude review/fix gate.
- [ ] Final report commit/push and upstream SHA verified.

## Review follow-up: leases and delivery claims (contract cycle-2-recovery-and-delivery-contract.md)
- [x] Interface and state rules pinned in spec.md before tests.
- [x] RED tests written FIRST in `test/cycle2-lease.test.js` and run (log `docs/product/02-planning-and-alignment/three-cycle-evidence/cycle2-lease-red.log`).
- [x] Implement the storage lease, fenced writes, MCP heartbeat/recovery, per-source checkpoint and exclusive delivery claim.
- [x] Focused + full Node GREEN recorded in converge.md; Codex reruns Docker/browser and the integrated gates.

## Final independent review: bounded delivery recovery (C2F-17-1)
- [x] Reproduce the uncapped `recoverUnknown` sweep with RED tests FIRST in `test/cycle2-final-review.test.js` (unit + real SQLite integration RED; spawned-server e2e is a characterization test that also passed before the fix). Log: `three-cycle-evidence/cycle2-final-claude-red.log`.
- [x] Make the sweep lease-driven and bounded (`limit` × `maxPasses`), keeping eventual progress, no duplicates and the live-claim rule; document the pre-lease attempt path.
- [x] Focused, full Node, Docker and browser gates recorded in `cycle-2-final-claude-review.md`.

## AC → named tests
| Test | Level | AC |
|---|---|---|
| `17 unit AC1: a run carries a server runId, the stable agent executor and a separate initiator; tool operation ids are stable` | unit | AC1 |
| `17 unit AC3: terminal latch settles a proposal exactly once and refuses unknown terminal states` | unit | AC3 |
| `17 unit AC2: workflow metadata vocabulary is closed and never carries free text` | unit | AC2 |
| `17 unit AC1: disclosure commits the actual bounded scope before returning data and withholds data on audit outage` | unit | AC1 |
| `17 unit AC3: delivery planning retries only unresolved recipients and never reports unknown as delivered` | unit | AC3 |
| `17 integration AC1: an approved agent change links run, tool start, disclosure, proposal, decision and committed mutation in SQLite` | real SQLite | AC1 |
| `17 integration AC3: reject, expiry, cancellation and an approve-versus-expiry race each settle once with a durable terminal and no mutation` | real SQLite | AC3 |
| `17 integration AC1: audit outage withholds disclosed data, blocks proposals from ever mutating and never hangs an approval` | real SQLite | AC1/AC3 |
| `17 integration AC3: tool failures are durable closed-code outcomes without raw error text` | real SQLite | AC3 |
| `17 integration AC2/AC3: delivery intent is durable before the side effect, partial completion retries only unresolved recipients and duplicates dedupe` | real SQLite | AC2/AC3 |
| `17 integration AC2/AC3: a crashed process leaves explicit unknown delivery and restart recovery closes its run and proposal exactly once` | real SQLite + SIGKILLed child process | AC2/AC3 |
| `17 e2e AC1/AC3: an HTTP chat turn through real tool wrappers and HTTP approve/reject produces one durable causal graph` | HTTP E2E | AC1/AC3 |
| `17 e2e AC2: the real MCP SDK stdio server durably records its run, disclosures and mutations while stdout carries only protocol frames` | MCP SDK stdio E2E (bug-first) | AC2 |
| `17 e2e AC2 (+#25 guard): the MCP server refuses a bound volume when VET_CLINIC_ID is missing, before any protocol data` | MCP stdio E2E | AC2/#25 |
| `17 e2e AC2/AC3: the real server process records restart recovery, scheduled snapshots and shutdown under system principals` | spawned `node server.js` E2E | AC2/AC3 |

## Existing regressions updated to the cycle-2 contract
- `test/audit-identity.test.js`: "AUD-001 integration carries the initiator and approving staff…" now expects actor = `system/agent` (executor), with the initiator and reviewer unchanged.
- `test/http-disclosure.test.js`: "AUD-016 … fails closed …" now expects exactly the pre-outage `workflow.proposal` event, and nothing during the outage.
