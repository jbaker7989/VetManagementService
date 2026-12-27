# Converge: #245 Operational tool-call logs omit clinical values

**Base:** `397714a`. **Branch:** `r16-245`. **Node:** v24.20.0. **Storage:** SQLite temp authorities only; no PostgreSQL, no `.env`, no live model.

## Change
- `lib/audit.js`: the shared sink builds every entry from `EVENT_FIELDS` (unknown fields dropped, object values other than the projected actor dropped, actor reduced to `type`/`id`/`clinicId`/`role`/`scopes`). `tool_call` now carries `tool` (or `unreviewed_tool`), `fields` (reviewed top-level names present, sorted), `fieldCount`, `unreviewedFieldCount` and, for unreadable args, `argsUnreadable`. `REVIEWED_TOOL_FIELDS` and `toolCallMetadata` are exported. The denylist (`maskArgs`, salted hashes, `PII_VALUE`) is removed.
- Call sites reviewed: `server.js` `streamTurn` (chat and intake) and `agent-home/mcp/server.js` `run` keep passing args to the boundary; comments only.
- `README.md` audit-log paragraph updated. `test/phase3.test.js` updated to the new contract.

## AC results
| AC | Evidence | Result |
| --- | --- | --- |
| I1 / AC1 | Unit: reported defect, unknown/nested/unexpected types, hostile args with no error output, sink allowlist and actor projection, reviewed-table drift. Integration: chat and intake through `createApp` with real tools. E2E: real `node server.js` stdout+stderr and real MCP stderr | Met. No synthetic value (names, contact data, clinical text, ids, MCP filename) appears in any captured output |
| I2 / AC2 | Unit: alert thresholds, windows and metadata. Integration and E2E: tool identity and field names per call; durable `workflow.tool_start` sequence equals the captured `tool_call` sequence; `find_patient` result scope, proposals and `patient.update` still recorded | Met |
| I3 | Three new files, one per level, listed in `tasks.md` | Met |

## Commands and counts
- Red (`evidence/red.log`): 9 tests, 0 pass, 9 fail, on unchanged `lib/audit.js`.
- Green focused: 9 tests, 9 pass.
- Related suites (`phase3`, `audit-identity`, `redteam`, `approval-security`, `trust-proxy`, `rx-scope`, `clinic-identity`, `http-audit-unit`, `agent-workflow-e2e`, `agent-workflow-integration`, `ambiguous-patient-names-mcp-e2e`, `mcp-approval`): 117 tests, 117 pass.
- `npm test` without PostgreSQL: 1728 tests, 1683 pass, 1 fail, 1 cancelled, 43 skipped. The fail and the cancel are timing-bound (`zod4-unit` 2 s limit test; `eval-replay` 180 s CLI test) under the parallel run; both files pass alone (17/17).
- `git diff --check` clean; `node scripts/audit-gate.js` exit 0.

## Not verified here (for Codex)
- `VET_PG_TEST_URL` run, browser, Docker and archive suites. The change has no storage code path, so PostgreSQL is not expected to differ.
- MCP `upsert_patient` success path through the web approval API (the e2e covers its tool_call line on the failure path only, since that path needs an integration token).

## Notes and possible follow-ups
- Operators lose argument values in `tool_call` lines, including record ids. Investigations use the durable workflow audit behind audit-history authorization.
- `logError` details from `publicError` (up to 300 characters of an error message) are a separate diagnostic outside this boundary. The e2e found no synthetic value in them on these paths, but a driver or validation message that quotes a value would still reach stderr. Not reproduced; worth a separate review if wanted.
- Integration with #209: the integration test seeds through `createTempStore` (legacy JSON). The e2e creates its patient through the chat workflow, so it does not depend on startup seeding.
