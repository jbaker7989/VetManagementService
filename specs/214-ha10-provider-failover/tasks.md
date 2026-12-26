# Tasks: #214 HA-10

Legend: [x] done. Each test task names the AC it proves (constitution III).

## Spec and red
- [x] T1 spec.md, plan.md (ACs from the issue and K1/K2).
- [x] T2 Stub provider servers (`test/helpers/stubProvider.js`) and report fixtures (`test/helpers/clinicalReportFixture.js`).
- [x] T3 Unit tests `test/ha10-provider-pool-unit.test.js` (AC1, AC2, AC3, AC4, AC5, AC7).
- [x] T4 Integration tests `test/ha10-provider-failover-integration.test.js` (AC1, AC2, AC3).
- [x] T5 End-to-end test `test/ha10-provider-failover-e2e.test.js` (AC1, AC2, AC4, AC5).
- [x] T6 Docker test `test/docker/ha10-providers.docker.test.js` (AC4, AC6, AC7).
- [x] T7 Red run recorded in `evidence/red.log`, committed before implementation (f1d4ae8).

## Implementation
- [x] T8 `lib/agentModel.js`: `configuredModels`, `parseModelList`, `applyModel`, `providerApiKey` (AC1, AC7).
- [x] T9 `lib/agents/providerPool.js`: breaker, classification, candidates, run, status, alert (AC1, AC3, AC4, AC5).
- [x] T10 `lib/agents/failoverSession.js`: restart-the-turn failover, stall timeout, write-tool finality, served model (AC1, AC5).
- [x] T11 `lib/eval/clinicalReport.js`, `scripts/eval.js` live fields, `scripts/eval-record.js`, `package.json` `eval:record` (AC2).
- [x] T12 `lib/rx/enablement.js` `isEligible`; `lib/eval/rxSession.js` any configured model (AC2).
- [x] T13 Wiring: `lib/agentSession.js`, `lib/rxAgent.js`, `lib/agents/specialistSession.js`, `server.js` run-end metadata, `lib/eval/worker.js` (eval sessions call their model directly) (AC1, AC2, AC5).
- [x] T14 `lib/publicError.js`, `lib/auditEvents.js`, `lib/workflowAudit.js`, `lib/archive/alerts.js` (AC4, AC5).
- [x] T15 `.env.example`, runbook section, ADR row (AC7).

## Green
- [x] T16 `npm test` with PostgreSQL 16 (`vet-pg-r11-214`), both eval replays, `npm run test:docker`. Results in converge.md.
