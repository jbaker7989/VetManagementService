# Tasks: #87 public errors only

- [x] T1 Read the plan (K3, #87 section), the issue and its comment, and the constitution.
- [x] T2 Ask the coordinator about the MCP `inputError` and permission errors (approved: `expose: true`, value-free).
- [x] T3 Unit tests `test/public-error.test.js` (AC1).
- [x] T4 Integration tests `test/public-error-integration.test.js` (AC2, AC3): chat, upload, confirm, row summary, approval tool result, `commitIntake`.
- [x] T5 E2E tests `test/public-error-e2e.test.js` with `test/helpers/failing-store-hooks.js` and `failing-store.js` (AC1, AC2, AC3): MCP read, MCP bulk intake rows, deliberate MCP errors.
- [x] T6 Run them failing; save `evidence/red.log`.
- [x] T7 `lib/publicError.js`.
- [x] T8 Apply at the four sites (`server.js`, `lib/approvalGate.js`, `agent-home/mcp/server.js`, `lib/intake.js`).
- [x] T9 Update `test/approval-security.test.js` (old expectation was the leak).
- [x] T10 Sweep the other `err.message` sites (AC4) into `converge.md`.
- [x] T11 `npm test` with PostgreSQL 16, both eval replays, `test:browser` regression; record in `converge.md`.
- [x] T12 Commit on `r10/87-public-errors`.

## Follow-up (coordinator task_35a506c2bcfa)
- [x] T13 Tests first (unit, integration ×2, e2e) showing the deliberate store and MCP approval API errors reach the model, chat and MCP; red saved to `evidence/red-followup.log`.
- [x] T14 Mark the value-free throw sites in `lib/store.js` and `lib/integrationProposals.js` with `expose: true` (throw sites only).
- [x] T15 Rerun `npm test` with PostgreSQL 16 and both eval replays; update `converge.md`; commit.

## Validation fix F3 (coordinator task_757d8e6e31df)
- [x] T16 Tests first with real `createSessionTools` / `createVetTools` and the SDK `runToolCall` (`test/public-error-tool-wrapper.test.js`); red saved to `evidence/red-f3.log`.
- [x] T17 Wrap every model-facing tool's `execute` in `lib/tools.js` with `publicMessage`; check the Rx and specialist agents.
- [x] T18 Rerun `npm test` with PostgreSQL 16 and both eval replays; update `converge.md`; commit.
