# Tasks and acceptance mapping

- [x] Read constitution, entire round plan, issue and existing implementations.
- [x] Clarify vocabulary/ambiguity and obtain expanded error-mapping permission.
- [x] Unit: reproduce canine validation rejection before implementation (AC1/3/5).
- [x] Unit: canonical vocabulary and invalid/ambiguous input matrix (AC1/2/5).
- [x] Integration: real-store consultations use canonical requests, preserve raw
  patient species and log verified options (AC1/3/5).
- [x] Integration: unknown/ambiguous species do not create model sessions or
  append agent messages (AC2).
- [x] End-to-end: canine HTTP consultation returns verified options (AC5).
- [x] End-to-end: invalid species 422 uses the exact message; other unverifiable
  422s retain the existing message (AC2).
- [x] Integration: proposal species gate accepts synonyms and refuses mismatches
  and ambiguity, without bypassing approval (AC4).
- [x] Record red evidence, implement, run all applicable suites, converge.
- [x] One local commit with required co-author, no push/PR/issue changes.

## Failing-first evidence
`node --test test/rx-species-synonyms.test.js` before implementation:
9 tests, 0 passed, 9 failed (exit 1). Complete output: evidence/red.log.
The first test reports `species must match the patient species` for canine.
The HTTP canine test returned 422 instead of 200. Unknown species reached the
model and returned unverifiable; the exact refusal-message assertion failed.
The model patient read returned canine instead of dog and the synonym proposal
was rejected with 400 instead of queued with 202.


## Approved eval follow-up (AC2)

- [x] Add measured-refusal integration test and unknown/ambiguous no-recording
  unit test; preserve recognized-species recording path in a separate unit test.
- [x] Run failing-first eval tests: 3 tests, 1 passed / 2 failed, exit 1;
  evidence/eval-red.log. Hedgehog metric was false; unknown species tried to
  open a nonexistent model recording instead of refusing before model access.
- [x] Implement pre-model refusal scoring in lib/eval/rx.js with the real
  createRxAgent gate and counted model-session creations and agent-message writes.
  Leave scorer, recordings and thresholds unchanged (msg_fe1259e250ee).

Final suite results are recorded in converge.md. The 12 new automated tests
cover all required levels (5 unit, 5 integration, 2 end-to-end).
