# Converge: #232 Preserve audit evidence when expiry is interrupted

**Base:** `04b5977`. **Node:** v24.20.0. **Adapters:** SQLite (`node:sqlite`) and PostgreSQL 16 (the coordinator's disposable service, one throwaway schema and roles per test, URL redacted). **Changed:** `lib/durableState.js`, `lib/pendingStore.js`, `lib/approvalGate.js`. **Test fixtures:** `test/helpers/auditFault.js` (new) and `test/storage-contract/postgresFactory.js` (additive).

## AC-to-test results
| AC | Test (level) | Red on base | Green |
| --- | --- | --- | --- |
| AC1, AC2 / G1, G2 | unit ×6, `test/approval-expiry-recovery-unit.test.js` | fail (no API) | 6/6 |
| AC1 / G1 (defect) | `integration (SQLite\|PostgreSQL): reproduction - a sweep whose terminal append fails neither counts it nor loses it` | fail `actual: 1, expected: 0` on both | pass on both |
| AC1, AC2 / G1, G2 | `integration (SQLite\|PostgreSQL): a failed terminal append stays a recoverable expiry, and two sweepers record exactly one terminal` | fail | pass on both |
| AC3 / G3 | `integration (SQLite\|PostgreSQL): a process stopped after its expiry claim is recovered as expired after restart, not cancelled` | fail | pass on both |
| G1 to G3 | `e2e (SQLite): an expiry interrupted by an audit failure and a killed server is recorded once after restart` | fail "the expiry decision is durable" (row lost) | pass |
| Regression | 76 files that reference the gate, pending store, durable state, workflow recovery or approvals (`evidence/targeted-files.txt`) with `VET_PG_TEST_URL` | — | 645/645 |
| Stability | the 13 new tests, 10 consecutive runs | — | 10/10 |

Commands and sanitized output are in `evidence/red.log` and `evidence/green.log`. The full integrated suites are left to Codex.

## Implementation choices
- I chose a durable, fenced retry record over an atomic transaction (spec, clarification 1). The claim lives on the existing row as `data.expiryClaim`. There is no schema or adapter change.
- The claim is token-fenced with a lease (`EXPIRY_LEASE_MS` = 60 s, `expiryLeaseMs` per gate). A stopped sweeper's claim becomes claimable when its lease lapses. `claimedAt` keeps the original decision time, and `attempts`, `failures` and `lastFailure` are counted.
- `sweepExpired()` keeps its number contract but now counts only finalized expiries. `expireDue()` gives the full result.
- The owner's in-process timer uses the same claim, so the original-process path cannot lose a terminal either.
- Faults in the integration and e2e tests are real database errors raised by a fixture trigger inside the adapter's own write transaction. They are not mocked appends.

## Findings
- **F1 (pre-existing, out of scope).** The `tool_call` info log line written by the chat route includes the proposed arguments, including the synthetic patient name (the phone is hashed). The e2e test asserts only that the expiry and workflow diagnostics are free of driver and patient text.
- **F2 (coordinate with #188).** A pending-retry expiry is not in `vet_approval_queue_depth`, which is correct because it no longer awaits a decision. It is visible today only through the `approval: expiry pending retry (<code>)` log line and the row's counters. If #188 wants an alert, a gauge can count `pending_approvals` rows that carry `expiryClaim`, for example through `stateStats` over all ages. I did not add one, because metrics are #188's scope.
- **F3 (handled).** If a proposal's recording finishes after its row was claimed, `pending.replace` rewrites the row without the claim. The fenced `finishExpired` then refuses, and the row stays due with its proposal event. The next sweep reports `already_finalized` (or records the terminal), so the outcome still converges on one terminal.
- **F4 (coordinate with #234).** No files overlap. Expected behavior under a lost PostgreSQL connection:
  - during the claim transaction, it rolls back and the row stays unclaimed;
  - during the terminal append, the outcome is `pending_retry`;
  - during `finishExpired`, the terminal is durable and the claim lapses, then the next sweep reports `already_finalized`.
  This interaction is reasoned through, not tested here. Codex's integrated run with #234 should confirm it.
- **F5.** The server e2e runs on SQLite only. A server process on PostgreSQL needs #211's production-mode fixtures. PostgreSQL is covered at the integration level with two stores on one schema, concurrent sweeps and a stopped claimer.

## Unresolved criteria
None.
