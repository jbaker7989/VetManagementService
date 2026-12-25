# Implementation plan

1. Reproduce each finding with a failing test (constitution II) and keep the red run.
2. Replace the hand-written catalog wrapper with `lib/rx/lazyCatalog.js`; separate JSON parsing from validation in `lib/rxAgent.js`.
3. Add small modules where a rule needs one home: `safetyAlerts`, `behavior`, `budget`, `turnLocks`. Extend the gate, registry, views, UI and prompts.
4. Change the five existing assertions that encoded the old sign-off rule or sender name, and no others.
5. Run focused tests, the full suite and both replay evaluations; converge.

## Analysis

- No migration: `allergies` is an optional field on the patient document.
- MA-25 turns off Ask Rx for any clinic enabled on an older report. That is intended.
- MA-29 locks are per process, as model sessions are. Replicas already need sticky sessions for chat.
