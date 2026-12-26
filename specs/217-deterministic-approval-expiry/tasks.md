# Tasks: #217 Deterministic approval expiry regression

Legend: [x] done. Each test task names the AC it proves (constitution III).

## Spec and red
- [x] T1 spec.md (I1 to I4 verbatim, AC1 to AC4 from the round plan, root cause, clarifications), plan.md (design, AC4 audit), checklist.md.
- [x] T2 Reproduce the reported failure under controlled ordering on a verbatim copy of the old test. Record R1 (forced 60 ms stall: `b.reject` returns false) and R2 (without the 80 ms sleep the sweep finds 0) in `evidence/red.log`.
- [x] T3 Baseline: run the unmodified old test 20 times on this loaded host (4 of 20 failed). Then run it 200 times under the AC3 load, recorded in converge.md.

## Harness (test-only fix)
- [x] T4 `test/helpers/approvalExpiry.js`: `expiryHarness`, `expirePending`, `stall`, `terminalsOf` (AC1).
- [x] T5 `test/helpers/durableAdapters.js`: `ADAPTERS` and `twoProcesses` with isolated directories and schemas (AC2, AC3).

## Tests (the three levels)
- [x] T6 **Unit** `test/durable-state-expiry-unit.test.js` (AC1):
  - pending at deadline − 1 ms and expired exactly once at the deadline after a 120 ms stall;
  - `expirePending` advances the host clock to the deadline;
  - `expirePending` seeds `notAfter` from a database-clock reading, leaves the host clock alone, and fails loudly on a lost row.
- [x] T7 **Integration** `test/durable-state-integration.test.js` → `integration (SQLite|PostgreSQL): two processes cannot both settle one proposal; expiry is recorded once by the sweep` (AC2, AC3): two stores on one authority, a stall between every step, cross-process refusal, real time alone expires nothing, concurrent (PostgreSQL) or sequential (SQLite) sweeps find exactly one, repeated sweeps find 0, no pending row is left, the patient is unchanged, one terminal per proposal.
- [x] T8 **End-to-end** `test/durable-state-expiry-e2e.test.js` → `e2e (SQLite|PostgreSQL): HTTP approval on two replicas settles once, and the swept proposal expires once, under controlled ordering` (AC2, AC4): two `createApp` servers, an HTTP session resumed across replicas, HTTP list, approve and refuse with 404, sweep expiry, an empty HTTP queue on both replicas, only the approved rename applied, one terminal per proposal.
- [x] T9 Mutation check (R3 in red.log): with the old 50 ms TTL, or with durable state on the real clock, the integration and e2e tests fail on both authorities.

## Green and load
- [x] T10 `evidence/trials.sh`: 200 consecutive trials per authority with `--test-concurrency=8` and 10 busy loops, the first failure kept (AC3).
- [x] T11 AC4 audit table in plan.md. The only vulnerable sleep has been removed.
- [x] T12 Targeted suites, the full `npm test` with PostgreSQL, and `git diff --check`. Results are in converge.md and `evidence/green.log`.
