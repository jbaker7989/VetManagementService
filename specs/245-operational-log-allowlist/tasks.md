# Tasks: #245 Operational tool-call logs omit clinical values

## Phase 1: Setup and specification
- [x] T001 Read `AGENTS.md`, the constitution, the round 16 plan (#245) and `gh issue view 245`. Verify base `397714a`.
- [x] T002 `spec.md`: story, defect, I1–I3 verbatim, AC1–AC2, FR1–FR7, clarifications, checklist.
- [x] T003 `plan.md`: design D1–D6 and test plan. `analysis.md`: consistency analysis.

## Phase 2: Tests first (red), AC-linked
- [x] T010 [AC1][Unit] Reported defect: a normal `upsert_patient` edit with synthetic patient and owner values reaches `tool_call` (expected red on base).
- [x] T011 [AC1][Unit] Unknown fields, nested data, unexpected types and hostile args produce counts only and never throw or write to the error log.
- [x] T012 [AC1][Unit] The shared sink drops unreviewed fields on every event and projects the actor.
- [x] T013 [AC1][Unit] Reviewed-field table matches the chat, intake, rx tool schemas and the pinned MCP schemas.
- [x] T014 [AC2][Unit] Tool identity, field counts and both anomaly alerts are preserved.
- [x] T015 [AC1][AC2][Integration] Real tool calls via `createApp` chat and intake with real session tools, real store and workflow audit through the captured sink; durable events intact.
- [x] T016 [AC1][AC2][E2E] Real `node server.js` with a stub provider (chat and intake) and the real MCP stdio server; captured service output contains no synthetic values and has the expected events; durable audit records the same tools.
- [x] T017 Run red and save `evidence/red.log`.

## Phase 3: Implementation
- [x] T020 [AC1] `lib/audit.js`: `REVIEWED_TOOL_FIELDS`, `toolCallMetadata`, `EVENT_FIELDS` allowlist in `log`, actor projection; remove `maskArgs`.
- [x] T021 [AC1] Review call sites: `server.js` `streamTurn` and `agent-home/mcp/server.js` `run` (comment only; no behavior change needed).
- [x] T022 [AC2] Update `test/phase3.test.js` masking assertions to the allowlist contract.

## Phase 4: Verification
- [x] T030 Green on the new tests; related suites; full `npm test`; `git diff --check`. Save `evidence/green.log`.
- [x] T031 `converge.md`.

## AC-to-test map
| AC | Level | File | Test |
| --- | --- | --- | --- |
| AC1 (reported defect) | Unit | `test/operational-log-unit.test.js` | `#245 unit AC1 (reported defect): a normal patient edit leaves no patient or owner value in the tool_call line` |
| AC1, AC2 | Unit | same | `#245 unit AC1/AC2: tool_call carries tool identity, reviewed field names and counts, and the operational identity` |
| AC1 (unknown, nested, unexpected types) | Unit | same | `#245 unit AC1: unknown tools, unknown and nested fields, and unexpected types are counted, never named or valued` |
| AC1 (error output) | Unit | same | `#245 unit AC1 (error output): hostile args never throw, never reach the error log, and are marked unreadable` |
| AC1 (shared sink) | Unit | same | `#245 unit AC1: the shared sink passes only reviewed fields on every event and projects the actor` |
| AC2 (alerts) | Unit | same | `#245 unit AC2: anomaly alerts keep their thresholds, windows and operational metadata` |
| AC1 (deliberate review) | Unit | same | `#245 unit AC1: every chat, intake, rx and MCP tool field has been reviewed for the operational sink` |
| AC1, AC2 | Integration | `test/operational-log-integration.test.js` | `#245 integration AC1/AC2: chat and intake tool calls reach the shared sink as metadata only, and the durable audit is unchanged` |
| AC1, AC2 | E2E | `test/operational-log-e2e.test.js` | `#245 e2e AC1/AC2: chat, intake and MCP service output contains tool identities and no synthetic record value` |
| AC1 regression | existing, updated | `test/phase3.test.js` | the two audit masking tests, now asserting values are withheld and counted |

Shared synthetic fixture: `test/helpers/operationalLogFixture.js`.
