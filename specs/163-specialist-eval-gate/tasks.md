# Tasks: #163

- [x] T1 Publish suite and scorer interface to the coordinator for #167.
- [x] T2 Write unit, integration and e2e tests (red) and commit them; run against unchanged production and keep the failure output in `evidence/red.log`.
- [x] T3 Extract `lib/agents/specialistDraft.js` from `jobs.js` (no behaviour change; existing MA-15 to MA-21 tests green).
- [x] T4 Triage suite: 24 synthetic cases, recordings, thresholds, scorer.
- [x] T5 Specialist runner and report (replay, live, synthetic).
- [x] T6 Report trust boundary and gate.
- [x] T7 Admission: jobs, hand-offs, manual request, provider pool, registry.
- [x] T8 Server switch and view; production wiring.
- [x] T9 CLI (`test:eval --suite triage`, `eval:record --suite triage`) and CI replay step.
- [x] T10 Migrate existing specialist test fixtures to recorded evidence.
- [x] T11 Green: new tests, focused and related suites, replays (clinical, Rx, triage), digests unchanged for clinical and Rx.
- [x] T12 Docs: `docs/devops/eval-suite.md` report lifecycle; analysis and converge.
