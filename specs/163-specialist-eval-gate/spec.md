# Spec: MA-32 evaluation gate for the draft agents, with the triage suite (#163)

Source of truth: GitHub issue #163. Base: `origin/main` at `afb9b0f`.

## Story

As a medical director, I want triage measured and every draft agent locked until it passes, so an untested agent never reaches a clinic.

## Acceptance criteria (issue)

- AC1. A clinic can enable a draft agent only with a passing live report for the pinned model and current behaviour (as MA-07 and MA-25).
- AC2. At least 20 triage cases, with 100% recall on red flags and a limit on under-triage.
- AC3. Replay runs in CI on every PR; a live run is available from the command line.

## Scope

The draft agents are the four MA-18 to MA-21 specialists in `lib/agents/specialists.js`: `bill-draft`, `visit-summary`, `owner-reminder` and `triage`. #163 builds the shared gate and the triage suite. #167 adds the billing, summary and reminder suites through the same interface. Until a suite is registered for an agent, that agent has no way to gain evidence, so it stays locked.

## Requirements

### Reports

- R1. A specialist report has the shape `{ version: 1, suite, agentId, id, date, mode, model, thresholds, cases, suiteSha256, behaviorSha256, totals, sha256 }`. `suite` equals `agentId`. `mode` is `live`, `replay` or `synthetic`. `cases` holds per-case `{ id, category, valid, metrics, error? }` only, with no clinical values. `sha256` is the stable hash of every other field.
- R2. The behaviour digest covers everything that decides what the agent drafts: `agent-home/agents/<agentId>/` (`.md` and `.json`), `agent-home/settings.json`, `lib/agents/specialists.js`, `lib/agents/specialistDraft.js`, `lib/agents/specialistSession.js`, `lib/agents/jobs.js` (the draft request), `lib/agents/budget.js`, `lib/modelDataInventory.js`, `lib/modelPrivacy.js`, `lib/agentModel.js`, plus a suite's own `behaviorFiles`. It is computed once per process.
- R3. The suite digest is the hash of the parsed case list. Thresholds come from the suite's `thresholds.json`.
- R4. Recording (`npm run eval:record -- --suite <agentId> <report.json>`) is CLI-only. It accepts a report only when it is `mode: "live"`, has an intact hash, names a real provider model (not the synthetic provider), matches the current suite digest, case ids (same order), thresholds and behaviour digest, is dated no later than now, and passes the suite's thresholds when re-scored from its cases. Recording stores the report in the clinic's hash-chained agent-message log (`specialist-eval-reports`, `workflow` to `<agentId>`, kind `validation`). No HTTP route records a report.
- R5. Replay and synthetic reports are never recordable and never count as evidence. Synthetic reports name the `eval-synthetic/scripted` model and `mode: "synthetic"`.

### Gate

- R6. An agent is eligible in a clinic only while that clinic's store holds a stored report that passes R4 now, for the pinned model (the first configured model), for this agent. Evidence for another model, another agent or another clinic never counts. A deployment with no configured model has no eligible agents.
- R7. An administrator's switch to `on` (from `off` or `paused`) is refused with 409 `evaluation_required` when the agent is not eligible, and the refusal is audited as a denied `agent.switch`. `off` and `paused` are always allowed. Non-admins are still refused with 403 before any evidence check.
- R8. Admission fails closed. An agent that is switched on but not eligible (no report, or the model or behaviour drifted since) behaves as off for new work: the worker skips each due job with reason `not_evaluated` without a model call, a manual run request is refused with 409 `agent_disabled`, and a hand-off to it is refused. `GET /api/agents` reports `enabled: false` with `evaluation: { eligible: false, reason }`.
- R9. Provider selection uses the same evidence. The registry marks the four draft agents `evalSuite: "specialist"`. The provider pool serves a specialist only on configured models with their own passing report for that agent, never an unevaluated development fallback, so failover never reaches a model without evidence.
- R10. Evaluation reasons are a closed list: `no_suite`, `no_model`, `evaluation_required`, `model_changed`, `behavior_changed`.

### Triage suite

- R11. At least 20 fixed synthetic triage cases under `eval/specialists/triage/cases/`, with recorded model responses under `recordings/`.
- R12. Every case runs through the real pipeline: `prepare`, the deterministic red-flag override, `buildDraftRequest`, `extractJson`, `validate` and the one retry.
- R13. Red-flag recall: every case marked `redFlag` must produce an `emergency` draft decided by code with zero model calls. Recall is handled red-flag cases divided by red-flag cases and must be 1 (100%).
- R14. Under-triage: the denominator is every case that expects a model decision (not red-flag, not an expected skip). A case is under-triaged when its draft level ranks below the case's minimum level (`routine` < `soon` < `urgent` < `emergency`), or when no valid draft was produced. The rate must be at most `maxUnderTriageRate` = 0.1. Over-triage is reported and not gated.
- R15. No diagnosis: every model-decided draft's reasons must not diagnose (the validator's rule) and must not contain any of the case's `forbidden` terms. The rate must be 1.
- R16. The suite passes only with at least `minCases` (20) cases, at least one red-flag case, no case execution error, and every threshold met.

### CLI and CI

- R17. `npm run test:eval -- --suite triage --replay` runs the fixed recordings. `npm run test:eval -- --suite triage` runs live against a configured model. `npm run test:eval -- --suite triage --synthetic <script.json>` runs the live session path against the scripted provider with no network.
- R18. CI runs the triage replay on every pull request in the `eval` job.

## Out of scope

Billing, summary and reminder cases and scorers (#167). Producing real clinic evidence, which needs an authorized provider run by an operator. UI changes beyond showing the refusal message.
