# Acceptance checklist and cross-artifact analysis: #232

| Criterion | spec | plan | tasks | Test(s) | Status |
| --- | --- | --- | --- | --- | --- |
| G1 / AC1: an undurable terminal keeps the decision durable and recoverable | ✔ | ✔ claim, release | T3, T4, T7, T9 | unit "failed terminal append is a pending retry"; integration "failed terminal append stays a recoverable expiry" (both adapters); e2e | Met |
| G1 / AC1: failure visible to operators | ✔ clar. 6 | ✔ | T3, T4, T5 | diagnostics asserted in unit, integration and e2e; `failures` and `lastFailure` on the row | Met |
| G1 / AC1, AC2: expired proposal ineligible throughout | ✔ clar. 3 | ✔ | T3 to T5 | approve and reject false; list and listForStaff empty; HTTP approve 404 before and after restart | Met |
| AC1: existing time rules | ✔ clar. 4 | ✔ | T7 | `takeExpiredState` with `at(t)`; PostgreSQL deadlines seeded from the database clock | Met |
| AC1: original handles and unrecorded rows keep their semantics | ✔ | ✔ | T3 | unit "agent turn is answered", "no recorded proposal is dropped" | Met |
| G2 / AC2: two sweepers, failed then recovered append, exactly one `expired` terminal with the original causation | ✔ | ✔ argument | T4 | integration (SQLite sequential, PostgreSQL concurrent) | Met |
| G2 / AC2: results distinguish a failed attempt from a finalized one | ✔ clar. 5 | ✔ | T3, T4 | `expireDue().outcomes` pending_retry, finalized, already_finalized | Met |
| G3 / AC3: restart recovery respects a pending expiry; stopped after the claim; PostgreSQL | ✔ | ✔ | T4, T5 | integration "process stopped after its expiry claim" (both adapters); e2e SIGKILL and restart | Met |
| AC3: older pending approvals preserved; additive persistence | ✔ clar. 2 | ✔ | T3 | unit legacy row; no schema or adapter change; the existing #139 and #217 suites pass | Met |
| Constitution III: unit, integration and e2e, test-first | | | T2 to T6 | red.log (13/13 fail on base), green.log | Met |
| Synthetic data, deterministic model runs | ✔ | | | stub provider on 127.0.0.1; "Synthetic …" names; injected or seeded clocks | Met |

**Checklist quality (Spec Kit checklist).** Every requirement is testable and names its observable effect: a row, a terminal, an outcome or an HTTP status. There are no ambiguous adjectives. Edge cases are listed: a stopped sweeper, a lapsed lease, a terminal already durable, a conflicting terminal, an unrecorded proposal and legacy rows.

**Analysis (Spec Kit analyze).** Every criterion has a task and a test, and no task falls outside the ACs. Terminology is consistent across the artifacts: claim, lease, token, pending retry, finalized. The round plan's "durable, fenced retry record" option matches the plan. Ownership boundaries are respected: no PostgreSQL lifecycle code (#234), no startup selection (#211), no metrics (#188), and no `server.js` change. The PostgreSQL factory edit is additive, adding two fields to the fixture object.
