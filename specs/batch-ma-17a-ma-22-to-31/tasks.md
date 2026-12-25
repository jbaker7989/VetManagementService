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

- [x] Failing tests first
- [x] Implementation
- [x] Full suite and replay evaluations (see converge.md)
- [ ] Live Rx evaluation on the pinned model (needs an API key)
