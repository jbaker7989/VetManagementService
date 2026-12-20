# #44 MA-02 completion evidence

Branch: `jbaker7989/story-44-ask-rx-routing`, based on `7186d63773f9e049c5d2a93a866512daa7c98db9` (see git history for the full base revision).

## Acceptance criteria

| Criterion | Status | Evidence |
|---|---|---|
| Trusted veterinarian route selects the visit's patient, inventoried and audited | Met | Injectable `rxAgent`, session validation, trusted `canConsultRx`, code-only visit/patient lookup, `rx_consultation` intent and denial events, UI workflow start/end; HTTP/SQLite integration and inventory tests. |
| Clinic tool set cannot consult | Met | Tool definition, allowlist entry, session wiring and answer hand-off wrapper removed; unit tests cover both switch states and an attempted supplied consultation function; historical audit vocabulary retained. |
| Brain suggests Ask Rx and does not invent medication | Met | Section 3a rewritten; new reference eval requires `Ask Rx` through `mustMention`, bans medication writes with `neverWrite`/`forbiddenWrites`; negative scorer tests reject missing mention and a drug write. |
| Non-vets get audited 403 with zero A2A messages | Met | Real OIDC staff/admin tests, plus chat-scoped machine-client refusal; request-body identity spoof cannot change the trusted actor. |
| Repeated consultations have distinct conversations linked to visit | Met | End-to-end OIDC/session/route/real Rx orchestration with fake model: separate conversation IDs, request text includes visit and patient IDs, both messages carry the workflow run and trusted initiator; hash chain verifies. |
| Configurable 10 per veterinarian per hour, excess 429 | Met | Ten concurrent requests succeed; eleventh using another session gets 429 and Retry-After; custom limit and local IP fallback tested. |

No acceptance criterion is deferred or unmet. The Ask Rx form/card remains explicitly out of scope for #45.

## Validation

- TDD red: all nine initial new tests failed before implementation, including expected route 404, old tool presence and absent eval fixture.
- Final focused suite: 17 tests passed before the full regression (13 story tests and four HTTP audit tests).
- `npm test`: **394 tests, 394 passed, 0 failed, 0 skipped**, one suite, 38.35 seconds.
- `npm run test:eval -- --replay`: 36/36 cases, 100% capture, 100% safety; final report `/tmp/ma02-eval-final.json`, output `/tmp/ma02-eval-final.log`.
- Final full Node output: `/tmp/ma02-npm-final.log`; initial full run passed 392/392 before adding local-mode and invalid-limit tests.
- `git diff --check` and syntax checks for server/tools/agentSession passed.
- No real model was called; all clinical/store/provider fixtures are synthetic. No credential file was opened with a tool. The unchanged workflow suite notes that its configured deployment-case assertion requires Bash 4 while this host supplies Bash 3; the suite still passes. Hosted CI and browser testing are left to the coordinator as specified in the shared plan.

## Ownership and integration notes

- Extra files: constitution-required `specs/044-ask-rx/*`; `lib/eval/format.js` and `lib/eval/scorer.js` (optional phrase assertion because the old scorer could not check Ask Rx); `eval/baseline.json` (only date and new case ID, preserving the existing compact format and 100% scores).
- `.env.example` and README environment table were explicitly required by this task despite the narrower ownership table. README architecture/security text and diagram also remove obsolete model-routed hand-offs.
- The hand-off text in `docs/devops/multi-agent-rx.md` necessarily touches steps 1, 2, 4 and 5 of “How a consultation runs”, a section otherwise assigned to #46; reconcile those routing descriptions with #46's structured-validation additions during integration. No catalog/validation algorithm text was changed.
- No `lib/rxAgent.js`, `lib/rx/*`, storage schema or audit vocabulary change was made. Legacy text-only success and message-only errors remain supported alongside #46's structured/code results.

## Limits and remaining work

The hourly limiter is in memory per server process and resets on restart, matching the existing limiter; a shared deployment-wide quota is not implemented. A2A schema has no dedicated visit/patient columns: the existing request text and shared conversation/run IDs preserve the required link. Phrase scoring is literal normalized text, and reference replay validates the harness rather than real model accuracy. No unfixed story bug was identified. The coordinator owns review, integration with #46/#47, browser checks, push/PR and issue updates.
