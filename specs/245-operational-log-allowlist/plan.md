# Plan: #245 Operational tool-call logs omit clinical values

## Context
- `lib/audit.js` `createAudit` is the one shared operational sink. The web app builds one in `createApp` (chat and intake call `audit.toolCall` from `streamTurn` in `server.js`), and the MCP stdio server builds one that writes to stderr (`run` in `agent-home/mcp/server.js`).
- `toolCall` logged `maskArgs(args)`: a denylist that hashed three contact keys, replaced six free-text keys with a length, and regex-hashed emails and phone numbers elsewhere. Names, breed, allergies, medications, treatment log, costs, ids and MCP filenames passed through.
- The durable workflow audit (`lib/workflowAudit.js`) separately records `workflow.tool_start` and `workflow.tool_result` with typed metadata and record scope, behind the audit-history authorization. #245 does not change it.

## Design
- **D1. Allowlist at the shared sink.** `createAudit`'s `log` builds each entry from `EVENT_FIELDS[event]` only; unknown fields are dropped. The actor is projected to `type`, `id`, `clinicId`, `role`, `scopes` (string or null values; scopes as strings).
- **D2. Tool-call metadata, never values.** `toolCallMetadata(tool, args)` (exported, pure) returns `{ tool, fields, fieldCount, unreviewedFieldCount }`. `tool` is the name if it is in `REVIEWED_TOOL_FIELDS`, else `unreviewed_tool`. `fields` is the sorted list of reviewed top-level keys present. `fieldCount` counts all own enumerable keys. Non-object args give `fieldCount: 0`. Inspection is wrapped so any throw yields `{ fieldCount: 0, unreviewedFieldCount: 0, fields: [] }` plus `argsUnreadable: true`.
- **D3. Reviewed table.** `REVIEWED_TOOL_FIELDS` lists every chat, intake, rx and MCP tool with its schema field names. A unit test compares it with `createVetTools` schemas for every context in `TOOL_NAMES` and with the pinned MCP schema snapshot (`test/fixtures/tool-schemas/mcp-tools.json`, itself checked against the live server by #69). A new tool or field fails that test until a reviewer adds it.
- **D4. Anomaly alerts unchanged.** Counting uses the raw tool name against `READ_TOOLS` and `MUTATION_TOOLS` as before; alert entries pass through the same allowlist.
- **D5. Call sites.** `server.js` `streamTurn` and MCP `run` keep calling `audit.toolCall({ tool, args, ... })`; the boundary owns filtering, so a future call site cannot bypass it by passing different args. MCP `bulk_intake` passes `{ filename, content }`; both values are now withheld. No change to `lib/agentSession.js` (#180) or `lib/store.js`.
- **D6. Removed denylist.** `maskArgs`, the hash salt and `PII_VALUE` go; nothing else used them.

## Tests (test-first)
- **Unit** `test/operational-log-unit.test.js`: reported defect (normal patient edit), every value class absent, nested/unknown/unexpected types, hostile args, other events' fields, actor projection, alerts, and the reviewed-table drift check.
- **Integration** `test/operational-log-integration.test.js`: real `createSessionTools` tool invocations against a real temp store and real workflow audit, routed through `createApp`'s `streamTurn` and a captured `createAudit` sink; durable `workflow.tool_start` events match the captured `tool_call` lines and still record scope.
- **End-to-end** `test/operational-log-e2e.test.js`: real `node server.js` with a stub OpenAI-compatible provider issuing tool calls with synthetic values for chat and text intake, and the real MCP stdio server driven by the SDK client; all captured stdout and stderr are scanned for every synthetic value; expected `tool_call` events and durable audit events are asserted.

## Risks
- Operators lose argument values in `tool_call` lines. Intended; the durable audit keeps record scope behind authorization.
- Existing tests asserting the old masking (`test/phase3.test.js`) are updated to the new contract, keeping their alert and source assertions.
