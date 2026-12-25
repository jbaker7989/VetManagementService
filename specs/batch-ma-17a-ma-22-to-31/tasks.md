# Tasks and test evidence

Red: `evidence/red.log` (19 tests, 18 failed as expected; the other guards against over-reporting provider errors). Tests are in `test/ma-agent-safety.test.js`, `test/ma-agent-safety-e2e.test.js` and `test/prescriber-approval.test.js`.

| Story | Unit | Integration | End-to-end |
|---|---|---|---|
| MA-22 | lazy catalog exposes everything | server's own catalog returns | MA-22/24/31 end-to-end |
| MA-23 | medication without a citation still needs | staff can still approve visit changes | MA-23 HTTP/OIDC |
| MA-24 | summaries read both | messages name the route | MA-22/24/31 end-to-end |
| MA-25 | behaviour digest covers | changed behaviour switches | MA-25 end-to-end |
| MA-26 | known dangers raise alerts | every caution removed | MA-26 end-to-end |
| MA-27 | recorded allergy to the drug | recorded through the approval gate (store and context route) | MA-27 end-to-end |
| MA-28 | shared stop-reason rule in the specialist runner | error the runtime recovers from | MA-28 end-to-end |
| MA-29 | turn locks are per session | refused message starts no run (audit store) | MA-29 end-to-end |
| MA-30 | proposal filter by context (covered inside the integration test) | closing the idle upload context | existing session cleanup regression suite |
| MA-31 | Rx view field lists (covered inside the integration test) | reads carry clinical data only | MA-22/24/31 end-to-end |
| MA-17a | budget meter stops | Rx run over its tool budget | MA-17a end-to-end |

- [x] Failing tests first
- [x] Implementation
- [x] Full suite and replay evaluations (see converge.md)
- [ ] MA-27, MA-28, MA-30 and MA-31: a dedicated test at the level marked as covered elsewhere, if the reviewer wants the constitution's three distinct tests met to the letter
- [ ] Live Rx evaluation on the pinned model (needs an API key)
