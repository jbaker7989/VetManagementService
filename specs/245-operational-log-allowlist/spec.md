# Spec: #245 Operational tool-call logs omit clinical values

**Issue:** [#245](https://github.com/jbaker7989/VetManagementService/issues/245) (bug, P1). **Base:** `397714a`. **Plan:** `plan-dev-round-16.md`, section #245.

## Story
As a clinic operator, I want operational tool-call logs to omit clinical values so they can be routed to the service log collector without disclosing patient records.

## Reported defect
Passing a regular patient edit to the operational audit sink (`lib/audit.js` `toolCall`) left the synthetic patient and owner names in the `tool_call` line. Only `email`, `phone`, `address` and six free-text keys were masked; every other argument value was logged as given. The web app (chat, intake) and the MCP stdio server emit this line on every tool execution, separately from the durable workflow audit.

## Live acceptance criteria (GitHub, verbatim)
- **I1.** Normal chat, intake and MCP tool-call diagnostics contain only approved operational metadata. Patient and owner names, contact data and clinical text stay out of logs, including in nested or newly added fields.
- **I2.** Preserve useful tool identity, counts and anomaly alerts. The authorized durable audit workflow continues to record its existing events.
- **I3.** Add unit coverage for log field filtering, an integration test with a real tool call routed through the log sink, and an end-to-end test asserting synthetic record values never appear in captured service logs.

## Plan criteria (round 16)
- **AC1.** Reproduce a normal edit that emits synthetic clinical values in an operational tool event. Apply an explicit allowlist at the shared logging boundary and review chat, intake and MCP paths. Test unknown fields, nested data, unexpected types and error output. A new tool field must require a deliberate review before it can appear in the operational sink. (I1, I3)
- **AC2.** Preserve approved tool identity and counts and useful anomaly alerts; compare captured operations with the durable workflow audit behind its existing authorization. Confirm values do not move to another operational diagnostic as a side effect. (I2, I3)

## Functional requirements
- **FR1** (AC1) `tool_call` carries no argument value. It carries the tool name (when reviewed), the sorted list of reviewed top-level argument field names that were present, and counts of present and unreviewed fields.
- **FR2** (AC1) The reviewed field list is an explicit per-tool table in `lib/audit.js`. An unknown tool is logged as `unreviewed_tool` with no field names. Unknown keys, nested keys and keys of the wrong shape contribute only to `unreviewedFieldCount`.
- **FR3** (AC1) The shared sink (`createAudit`'s `log`) passes only fields reviewed for each event type. Unknown event fields are dropped. The actor is reduced to `type`, `id`, `clinicId`, `role` and `scopes`.
- **FR4** (AC1) `toolCall` never throws on hostile input (cyclic, getters that throw, proxies, BigInt, non-object args) and writes nothing to the error log.
- **FR5** (AC1) A unit test compares the reviewed table with the chat tool and MCP tool input schemas, so a new tool or field fails the suite until the table is reviewed.
- **FR6** (AC2) The `bulk_reads` and `repeated_mutation_proposals` alerts keep their thresholds, windows and metadata. Other events (`api_activity`, `system_activity`, `approval_rejected`, `injection_phrase`) keep their current fields.
- **FR7** (AC2) The durable workflow audit (`workflow.tool_start`, `workflow.tool_result`, proposals) is unchanged, and every captured `tool_call` has a matching durable `workflow.tool_start` for the same tool.

## Clarifications (`/speckit.clarify`)
- **Q1. Are record ids approved metadata?** No values at all are logged, including ids. The durable workflow audit already records the disclosed record ids behind its authorization. Ids supplied by the model are free text and may hold a name.
- **Q2. Are argument field names safe?** Only names in the reviewed table, which come from code-defined schemas. Model-supplied extra keys can hold data (for example `{"Ann Synthetic": 1}`), so they are counted, not named.
- **Q3. Nested fields (`owner.name`, `medications[].drug`)?** Only top-level names are listed. Nested content is never inspected or named.
- **Q4. Existing hashing of contact values?** Removed. Per-process salted hashes of short contact values can be brute-forced and are no longer needed once values are not logged.
- **Q5. Session id, client IP and actor?** Kept. They are operational identity already used for anomaly correlation, not clinical record values.
- **Q6. `lib/agentSession.js`?** Not changed. #180 owns it; the chat and intake call site is `streamTurn` in `server.js`.
- **Q7. Other diagnostics (`logError`, publicError details)?** Out of the tool-call boundary. The e2e test captures the full service stdout and stderr and asserts the synthetic values are absent from all of it, so a value moved to another diagnostic would fail.

## Requirements checklist (`/speckit.checklist`)
- [x] Every AC maps to at least one unit, integration and end-to-end test (see `tasks.md`).
- [x] Synthetic values only: invented names `Ann Synthetic`, `Pickle Testcase`, reserved `example.test` addresses, `555-01xx` numbers.
- [x] No real clinic data, live model, shared database fixture or local `.env`.
- [x] Chat, intake and MCP call sites reviewed (`server.js` `streamTurn`; `agent-home/mcp/server.js` `run`).
- [x] Unknown fields, nested data, unexpected types and error output each have a test.
- [x] Reviewed-field table drift is detected by a test.
- [x] Anomaly alerts and durable audit preserved and asserted.
- [x] Scope limited to #245 files; `lib/agentSession.js` and `lib/store.js` untouched.
