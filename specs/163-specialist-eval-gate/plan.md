# Plan: #163

## Existing boundaries reused

- `lib/agents/specialists.js` (prepare, red flags, validate) and `lib/agents/jobs.js` (`buildDraftRequest`, draft loop).
- Rx report trust boundary: `lib/rx/enablement.js` and `lib/eval/clinicalReport.js` (hashing, policy, agent-message log evidence, CLI-only recording).
- Switches `lib/agents/switches.js`, store `setAgentState`, server `PUT /api/agents/:id`, provider pool `lib/agents/providerPool.js`.

## New modules

- `lib/agents/specialistDraft.js`: the model draft loop (build request, call, parse, validate, one retry) extracted from `jobs.js` so the worker and the evaluation share one path.
- `lib/eval/specialists/index.js`: static map of suite id to suite module. `lib/eval/specialists/triage.js`: the triage suite and scorer.
- `lib/eval/specialistRunner.js`: loads cases, runs each case through `prepare` and `specialistDraft`, scores it, and builds the report. Model callers: replay (recordings), live (`runSpecialistModel` on a given configured model) and synthetic (scripted provider on the real session).
- `lib/eval/specialistReport.js`: behaviour digest, report hash, policy, `recordSpecialistReport`, `createSpecialistGate({ store, env, now, suites, behaviorDigest })` with `status(agentId)` and `isEligible(agentId, model)`.

## Changed modules

- `lib/agents/jobs.js`: `evaluation` dependency (default: the real gate). `process`, `request` and hand-offs treat an ineligible agent as off (`not_evaluated`).
- `lib/agents/providerPool.js` and `registry.js`: `evalSuite: "specialist"`; per-agent evidence, no development fallback.
- `lib/agents/specialistSession.js`: optional model and runtime hook, for evaluation of a chosen model and the synthetic provider.
- `server.js`: `specialistGate` option; `PUT /agents/:id` refuses `on` without evidence; `GET /agents` reports evaluation.
- `lib/agentSession.js`: production wiring.
- `scripts/eval.js`, `scripts/eval-record.js`: specialist suites. `.github/workflows/ci.yml`: triage replay.
- Test fixtures: record evidence through `recordSpecialistReport` and pass the real gate.

## Test plan (constitution III)

| Level | Test | AC |
| --- | --- | --- |
| Unit | `test/specialist-eval-163-unit.test.js`: red-flag override and zero model calls, triage scoring and summarize thresholds, under-triage denominator, no-diagnosis, refusal of incomplete, replay, synthetic, stale, future-dated, tampered, relaxed-threshold and mismatched reports. | AC1, AC2 |
| Integration | `test/specialist-eval-163-integration.test.js`: real SQLite store; record evidence, gate status per model, per agent and per clinic; drift; admission skips `not_evaluated` without model calls; manual request refused; provider pool uses evidence only. | AC1 |
| End-to-end | `test/specialist-eval-163-e2e.test.js`: the real `scripts/eval.js` CLI (replay and synthetic), `scripts/eval-record.js` CLI, and the HTTP admin switch with OIDC admin and the worker: reportless refusal, matching report permits on and a triage draft, drift removes eligibility. | AC1, AC2, AC3 |
