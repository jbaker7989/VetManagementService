# Analysis: #163 (Spec Kit analyze)

Consistency check across `spec.md`, `plan.md`, `tasks.md` and the issue.

| Requirement | Plan element | Task | Test |
| --- | --- | --- | --- |
| R1–R3 report, behaviour and policy digests | `lib/eval/specialistReport.js`, `specialistRunner.js` | T5, T6 | unit: recording refusals; unit (review): scorer change makes evidence stale |
| R4–R5 CLI-only recording, no replay or synthetic evidence | `recordSpecialistReport`, `scripts/eval-record.js` | T6, T9 | unit: refusals; e2e: replay and synthetic reports refused by the CLI |
| R6 per clinic, model and agent | `createSpecialistGate` | T6 | integration: per clinic, model, agent; unit: closed reasons |
| R7 admin switch | `server.js` `PUT /api/agents/:id` | T8 | e2e: 409 `evaluation_required`, denied audit, 403 for non-admin |
| R8 admission fails closed | `lib/agents/jobs.js` `stateOf` | T7 | integration: skipped `not_evaluated`, no model call, manual request refused; e2e: drift |
| R9 provider selection | `providerPool.js`, `registry.js`, `failoverSession.js` | T7 | integration: pool serves only evaluated models, no development fallback |
| R10 closed reasons | `EVALUATION_REASONS` | T6 | unit: gate reasons |
| R11–R16 triage suite | `lib/eval/specialists/triage.js`, `eval/specialists/triage/` | T4 | unit: replay recall, scoring and thresholds |
| R17 CLI | `scripts/eval.js` | T9 | e2e: replay, synthetic, live without a model fails |
| R18 CI | `.github/workflows/ci.yml` | T9 | CI `eval` job step |

Findings:

- A1 (resolved): the behaviour digest includes `lib/agents/jobs.js`, so any worker change asks for new evidence. This is deliberate: the draft request is built there, and the specialist code path is shared through `specialistDraft.js`.
- A2 (resolved after review): the report policy digest covers the scorer code (the runner, the gate, the suite registry, the suite module and any `scorerFiles`), and the behaviour digest covers the active drug catalog manifest, recomputed when the catalog generation changes.
- A3 (resolved after review): explicit nonclinical per-case `counts` are kept in reports and checked as named non-negative integers.
- A4 (open, owned by #167): `bill-draft`, `visit-summary` and `owner-reminder` have no registered suite, so they cannot be enabled on this branch. Test fixtures use a placeholder suite through the gate's `suites` constructor argument until #167 registers the real ones.
- A5 (accepted): a report's hash is integrity, not a signature. The trust boundary is operator access to the CLI and the clinic store, as for Rx and clinical evidence.
