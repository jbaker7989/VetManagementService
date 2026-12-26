# Tasks and acceptance mapping (#69)

## Setup and Spec Kit gates
- [x] T1 Read `AGENTS.md`, the constitution, the round-10 plan (#69 section, K1-K3) and issue #69 with its 2026-12-25
      backlog comment. Branch `r10/69-zod4-tests` from `origin/main` 650b194.
- [x] T2 Specify: `spec.md` (AC1-AC5) and `plan.md`.
- [x] T3 Clarify: decisions 1-5 in `spec.md` (zod 3 baseline impossible, two schema views, upload rows, child-process
      memory probe, no schema edits needed).
- [x] T4 Checklist and analyze: every AC maps to at least one test below; each level (unit, integration, e2e) has at
      least one new test; no production file is edited, so K1-K3 need no change here. The e2e and integration server
      starts set `VET_MODE=development` (K1) so they keep working after #190 merges.

## RED (tests first)
- [x] T5 Snapshot helper `test/helpers/toolSchemaSnapshot.js` and probe `test/helpers/oversized-probe.js` (test code).
- [x] T6 Unit `test/zod4-unit.test.js` (AC1, AC3, AC4).
- [x] T7 Integration `test/zod4-integration.test.js` (AC3, AC4).
- [x] T8 E2E `test/zod4-e2e.test.js` (AC3, AC4).
- [x] T9 Run before the fixtures exist: the snapshot tests fail as "missing" (`evidence/red.log`, run 1).
- [x] T10 Mutation runs, each reverted, recorded in `evidence/red.log`: the costs `.max()` removed (8 tests fail);
      the tool's cost check removed (1 fails); a tool description changed (both snapshot tests fail with a diff).

## GREEN
- [x] T11 Record `test/fixtures/tool-schemas/{pi-upsert_patient,pi-upsert_visit,mcp-tools}.json` with
      `UPDATE_TOOL_SCHEMAS=1`; confirm the MCP and pi upsert schemas are identical.
- [x] T12 `npm audit --omit=dev` and `npm ls zod` saved to `evidence/audit.log` (AC1).
- [x] T13 Full suites (AC5): `npm test` with PostgreSQL 16, both eval replays, `npm run test:browser`,
      `npm run test:docker`; results in `converge.md` and `evidence/green.log`.
- [x] T14 `converge.md`: AC → test table, the schema findings, deviations and follow-ups.

## Test map
| Level | Test | AC |
|---|---|---|
| Unit | `zod4-unit`: pi agent upsert schemas match their snapshots | AC3 |
| Unit | `zod4-unit`: a difference fails with a line diff and the update instruction | AC3 |
| Unit | `zod4-unit`: the converted schema keeps limits and the office-charge text, not the refinements | AC3 |
| Unit | `zod4-unit`: the pi upsert_visit tool enforces cents and charge rules before proposing | AC2, AC3 |
| Unit | `zod4-unit`: every array in the tool schemas has `maxItems` | AC4 |
| Unit | `zod4-unit`: 100,000 items in each of 7 entry points rejected by the limit, < 2 s, < 256 MB | AC4 |
| Unit | `zod4-unit`: zod `^4.6.7` declared and installed version ≥ 4.6.6 | AC1 |
| Integration | `zod4-integration`: a caller's office-charge line is recomputed by the store | AC3 |
| Integration | `zod4-integration`: HTTP body limit refuses 100,000 cost lines (413) before validation | AC4 |
| Integration | `zod4-integration`: 100,000 compact lines under the limit refused by `.max()` (400), no proposal | AC4 |
| E2E | `zod4-e2e`: MCP `tools/list` matches `mcp-tools.json` | AC3 |
| E2E | `zod4-e2e`: MCP refuses a non-whole-cents amount | AC2, AC3 |
| E2E | `zod4-e2e`: MCP refuses 100,000 cost lines and 100,000 upload rows in bounded time, nothing written | AC4 |
| Existing | `intake.test.js` (upload row messages incl. unrecognized keys), `billing.test.js`, `discounts.test.js`, `approval-bill-preview.test.js` (cost messages), `dependency-compatibility.test.js` (zod 4 through the MCP SDK) | AC2 |
