# Plan: #87 public errors only

## Design
`lib/publicError.js` (new, K3):
- `PUBLIC_CODES`: frozen set `PRESCRIPTION_RECORD_INCOMPLETE`, `TOOL_LIMIT`, `VALIDATION`.
- `isPublicError(err)`: `err.expose === true` (exactly), an allowlisted string `code`, or a `ZodError`. Non-errors and non-string messages are never public.
- `publicMessage(err, fallback, { log, context } = {})`: the message when public (a `ZodError` is worded `path: message; …`, bounded, as `lib/intake.js` words row errors), otherwise `fallback`. With `log`, a hidden error is logged once as `<context>: hidden from client (<reason>): <detail>`, the detail being one line, control characters removed, at most 300 characters. The two-argument form is the K3 contract; the options are additive.
- `reasonCode(err)` returns one of the frozen `REASON_CODES`: `validation`, `conflict`, `not_found`, `permission_denied`, `tool_limit`, `storage_unavailable`, `storage_busy`, `io_error`, `timeout`, `internal`. It reads only `code`, `status`, `name` and a fixed I/O pattern, never record values.

## Sites (edits kept to the lines the item needs; `server.js` and `lib/approvalGate.js` are shared this round)
| File | Change |
|---|---|
| `server.js` | import; `turnErrorMessage` (chat and upload sends) uses `publicMessage` with context `agent turn failed`; upload confirm sends `publicMessage(err, CONFIRM_FAILED, …)` with context `upload confirm` |
| `lib/approvalGate.js` | import; `saving failed: ${publicMessage(err, "the clinic records could not be updated", …)}` with context `approval apply` |
| `agent-home/mcp/server.js` | imports; `errorResult` uses `publicMessage` (fallback "The request could not be completed. Nothing was saved.", context `mcp tool`, logged to stderr); `expose: true` on `inputError` and the permission refusal; a JSON `SyntaxError` becomes "Content is not valid JSON" (coordinator approved) |
| `lib/intake.js` | imports; `commitIntake(store, plan, context, { log = logError } = {})`; a row error is `publicMessage(err, "this row could not be read", { context: "upload row" })` |

## Tests (test-first)
- **Unit** `test/public-error.test.js`: rule, allowlist, zod wording, reason codes, log line.
- **Integration** `test/public-error-integration.test.js`: real routes over HTTP with failing stores and pending stores (chat, upload, confirm, row summary), the approval gate through the model-facing `upsert_patient` tool, and `commitIntake`.
- **End-to-end** `test/public-error-e2e.test.js`: the real MCP stdio server under the SDK client, with `test/helpers/failing-store-hooks.js` (`node --import`) swapping its store for one whose named operations throw the SQLite text; plus the deliberate MCP errors.
- Existing `test/approval-security.test.js` expected the leaked `saving failed: disk unavailable`; it now expects the fixed text.

## Verification
`npm test` with a throwaway `postgres:16` (`vet-pg-r10-87`), both eval replays (agent-home changed). No UI files change, so `test:browser` is run as a regression check only; `test:docker` is not required for #87.
