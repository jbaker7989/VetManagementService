# Spec: #87 SEC public errors only

**Issue:** [#87](https://github.com/jbaker7989/VetManagementService/issues/87) (bug, P2, security, 2 pts) · **Round:** 10, Claude E · **Base:** `main` at 650b194 · **Contract:** K3 in `plan-dev-round-10.md`

## Problem
Raw internal `err.message` text (SQLite errors, file paths, provider text) reached:
- staff, in the upload-confirm NDJSON `type: "error"` event (`server.js`). The chat and upload streams were already partly covered by #168 (only `expose` errors showed), but they did not log a reason code and did not honour allowlisted codes;
- the model, as `saving failed: ${err.message}` in the approval tool result (`lib/approvalGate.js`);
- MCP clients, through `errorResult` (`agent-home/mcp/server.js`);
- staff and MCP clients, in a rejected row's `errors` in the upload summary (`lib/intake.js`).

## Acceptance criteria
- **AC1 (rule):** only errors with `expose === true`, a code in a closed allowlist (`PRESCRIPTION_RECORD_INCOMPLETE`, `TOOL_LIMIT`, `VALIDATION`), or a zod validation error show their message. Everything else shows fixed text, and the detail goes to `logError` with a closed reason code (`reasonCode(err)`). Lives in the new `lib/publicError.js` (K3: `publicMessage(err, fallback)`, `reasonCode(err)`).
- **AC2 (sites):** the rule is applied at the four places: the chat, upload and upload-confirm NDJSON error sends; the approval `saving failed` tool result; MCP `errorResult`; intake rejected-row errors (zod messages still show; any other error becomes "this row could not be read").
- **AC3 (proof):** a store that throws `new Error("SQLITE_IOERR: /var/lib/vetscribe/clinic.db disk I/O error")` produces the generic message in the NDJSON stream (chat, upload, confirm), the approval tool result the model receives, the MCP tool result and the upload row summary. None contains the path or `SQLITE_IOERR`. `logError` receives the reason code. Exposed and allowlisted errors still show their message.
- **AC4 (sweep):** every other `err.message` in `server.js`, `lib/` and `agent-home/mcp/` that reaches a response, the model or an MCP client is listed in `converge.md` as fixed or already safe, with the reason.

## Coordinator decision (msg_c3e0f55dc337)
The MCP server's deliberate client errors, `inputError` and the `Permission X required` refusal, carry `expose: true`. `inputError` must be value-free, so a JSON parse failure (whose `SyntaxError` text can quote the uploaded content) is reported as "Content is not valid JSON". A test proves both messages still reach the MCP client.

## Out of scope
- Changing which errors other modules mark `expose` (for example `lib/integrationProposals.js` or the plain `Error`s in `lib/store.js`). They now show as fixed text at these four sites; see `converge.md`, "Behaviour changes".
