# Tasks: #260 HA-04 nginx host route

## Phase 1: Specification
- [x] T001 Read `AGENTS.md`, the constitution, the rounds 17–18 plan gates and `gh issue view 260`. Verify base `6fb4518` = PR #253 head.
- [x] T002 `spec.md`, `plan.md`, `analysis.md`. Save the CI run 94 failure as `evidence/ci-run-94-red.log`.

## Phase 2: Tests first (red)
- [x] T010 [AC1][AC2][Unit] `test/ha04-nginx-host-route-unit.test.js`.
- [x] T011 [AC1][AC3][Integration] `test/ha04-nginx-host-route-integration.test.js`.
- [x] T012 [AC3][AC4][E2E] `test/ha04-replica-chat-e2e.test.js` uses the helper.
- [x] T013 Run red; save `evidence/red.log`.

## Phase 3: Implementation
- [x] T020 [AC1][AC2][AC3] `test/helpers/nginxHostRoute.js`.

## Phase 4: Verification
- [x] T030 Green: unit, integration, e2e on macOS Docker Desktop with PostgreSQL 16; Linux host mode inside a Linux container on the Docker VM. Save `evidence/green.log`.
- [x] T031 `converge.md`.
- [x] T032 `docs/devops/chat-transcripts.md`: one sentence on the proxy route per platform.

## AC-to-test map
| AC | Level | File |
| --- | --- | --- |
| AC1, AC2 | Unit | `test/ha04-nginx-host-route-unit.test.js` |
| AC1, AC3 | Integration | `test/ha04-nginx-host-route-integration.test.js` |
| AC3, AC4 | E2E | `test/ha04-replica-chat-e2e.test.js` |
