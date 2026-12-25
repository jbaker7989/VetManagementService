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
