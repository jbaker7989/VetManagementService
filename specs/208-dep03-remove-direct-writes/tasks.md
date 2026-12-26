# Tasks: DEP-03, remove `VET_MCP_DIRECT_WRITES` (#208)

## Failing tests first
- [x] T1 Unit, `test/mcp-direct-writes-removed.test.js`: `mcpDirectWritesSet` (AC2); the refusal and startup texts name
  the replacement and carry no values (AC1, AC2); `productionProblems` no longer lists the variable (AC4).
- [x] T2 Integration, same file: real stdio MCP process with real SQLite. Each write tool × {development, production,
  no `VET_MODE`} × {unset, `true`} is refused; lists unchanged; durable `denied` outcomes; one startup error only when
  set; reads still work (AC1, AC2). The error never echoes the value (AC2).
- [x] T3 End-to-end, same file: real MCP process, real app over HTTP with OIDC staff sign-in, `VET_MODE=development`
  and `VET_MCP_DIRECT_WRITES=true`. A clinic-scoped upsert is pending in the queue, nothing is saved, and approval
  saves it (AC2, AC3).
- [x] T4 Ran T1–T3 before implementing: 11/11 failed for the expected reasons → `evidence/red.log`.

## Implementation
- [x] T5 `lib/startupChecks.js`: remove `directMcpWritesRequested` and the production problem; add
  `MCP_WRITE_NEEDS_CLINIC`, `MCP_DIRECT_WRITES_REMOVED` and `mcpDirectWritesSet`.
- [x] T6 `agent-home/mcp/server.js`: remove the direct path and `developmentMode`; log the startup error; add
  `requireClinic` (durable `denied`, reason `unauthenticated`), used by both upserts and by `bulk_intake` before it parses.

## Existing tests moved to the approval path or the refusal
- [x] T7 `test/mcp-approval.test.js`: the opt-in test now asserts refusal and the startup error; the discount
  schema test goes through the clinic-scoped OIDC approval fixture.
- [x] T8 `test/production-mode-integration.test.js`: development added to the refusal matrices; the "development keeps
  unscoped bulk" regression becomes "clinic-scoped bulk still commits ordinary rows".
- [x] T9 `test/production-mode-unit.test.js`, `test/production-mode-e2e.test.js`: the variable is no longer a
  production problem.
- [x] T10 `test/public-error-e2e.test.js`: the unscoped refusal is a deliberate message; bulk parse errors and the
  store-fault row test run clinic-scoped.
- [x] T11 `test/zod4-e2e.test.js`: its MCP process is clinic-scoped, so the 100,000-row upload still reaches the row
  limit. This test used unscoped bulk intake too; see `converge.md`.

## Docs
- [x] T12 `agent-home/mcp/SKILL.md` ("No clinic identity", "Local development"), README MCP section, runbook mode
  table, `deprecations.md` row 3 (Removed, round 11) and its section, `.env.example`.

## Follow-up (coordinator, round 11): AC6 and the AUD-001 table
- [x] T14 Failing tests first, `test/mcp-bulk-sensitive-updates.test.js`: unit `changedSensitiveUpdateFields`;
  integration on SQLite and PostgreSQL (held rows, unchanged values, new patients, disguised and colliding keys in
  JSON and CSV); e2e through the clinic-scoped MCP server. 6/6 failed → `evidence/red-bulk-sensitive.log`.
- [x] T15 `lib/integrationProposals.js`: `changedSensitiveUpdateFields` and `holdSensitiveUpdates`; the MCP server
  runs the planned rows through `holdSensitiveUpdates` before committing.
- [x] T16 Mutation: the comparison returns nothing → 6/6 fail (`evidence/mutation-bulk-sensitive.log`).
- [x] T17 `docs/security/aud-001-oidc-setup.md`: the "Unscoped MCP direct writes" column is removed, with a pointer to
  deprecations row 3. `SKILL.md`: the bulk-intake rule now covers weight and owner contact changes.

## Validation fixes (Codex round 11: N6, N10), branch `r11/fix-208` from the integration head `b6667e9`
- [x] T18 N6: reproduce on the integration head. 5/6 fail, because #88 rejects every row for a patient named twice in
  one file, before the sensitive-update check runs (`evidence/red-n6-fixtures.log`).
- [x] T19 N6: give each case its own patient (integration on both adapters, and e2e), and add a separate duplicate-file
  test on both adapters. 8/8 pass (`evidence/green-n6-fixtures.log`). Mutation (no comparison): the 6 sensitive tests
  fail and the 2 duplicate tests still pass (`evidence/mutation-n6-fixtures.log`). No production code change.
- [x] T20 N10: trailing whitespace stripped from the four evidence logs (38 lines, content unchanged; `git diff -w` is
  empty). The new logs are stripped too.

## Verify
- [x] T13 `npm test` with PostgreSQL 16 (`vet-pg-r11-208`), both eval replays, `npm run test:docker`.
