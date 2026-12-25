# Tasks and test evidence

Red: `evidence/red.log` (19 tests, 18 failed as expected; the other guards against over-reporting provider errors). Tests are in `test/ma-agent-safety.test.js`, `test/ma-agent-safety-e2e.test.js` and `test/prescriber-approval.test.js`.

| Story | Unit | Integration | End-to-end |
|---|---|---|---|
| MA-22 | lazy catalog exposes everything | server's own catalog returns | MA-22/24/31 end-to-end |
| MA-23 | medication without a citation still needs | staff can still approve visit changes | MA-23 HTTP/OIDC |
| MA-24 | summaries read both | messages name the route | MA-22/24/31 end-to-end |
| MA-25 | behaviour digest covers | changed behaviour switches | MA-25 end-to-end |
| MA-26 | known dangers raise alerts | every caution removed | MA-26 end-to-end |
| MA-27 | recorded allergy to the drug | saved through the approval gate and read back | MA-27 end-to-end |
| MA-28 | only the last assistant message decides | error the runtime recovers from | MA-28 end-to-end |
| MA-29 | turn locks are per session | a chat turn does not block an upload; a failed turn frees the session | MA-29 end-to-end |
| MA-30 | cancelling by source | closing the idle upload context | MA-30 end-to-end |
| MA-31 | clinical views drop identity and billing | reads carry clinical data only | MA-22/24/31 end-to-end |
| MA-17a | budget meter stops | Rx run over its tool budget | MA-17a end-to-end |
| #84 (MA-17a) | tool-call cap is 20 and a timeout has its own error type | a turn that never answers is aborted before the failure is logged | #84 end-to-end: 502, no answer |

- [x] Failing tests first
- [x] Implementation
- [x] Full suite and replay evaluations: 1,333 passed, 0 failed, 0 skipped with PostgreSQL 16; browser suite 49 passed; clinical 36/36 and Rx 24/24 replay cases
- [ ] Live Rx evaluation on the pinned model (needs an API key)

MA-24 is tracked in issue #85 and MA-17a in issue #84, both open before this batch. The failing run for #84 is `evidence/issue-84-red.log`.
