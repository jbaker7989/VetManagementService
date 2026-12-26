# Plan: DEP-03, remove `VET_MCP_DIRECT_WRITES` (#208)

## Design
1. **`lib/startupChecks.js`**
   - Remove `directMcpWritesRequested` and the `VET_MCP_DIRECT_WRITES` entry in `productionProblems` (AC4).
   - Add value-free, exposed-safe constants and a predicate, so the MCP server and the tests share one text:
     - `MCP_WRITE_NEEDS_CLINIC`: the tool refusal for an unscoped write; names `VET_CLINIC_ID`, staff approval and
       `agent-home/mcp/SKILL.md`, and says nothing was saved.
     - `MCP_DIRECT_WRITES_REMOVED`: the startup error; says the variable is removed and ignored and names the
       clinic-scoped proposal settings.
     - `mcpDirectWritesSet(env)`: true for any non-blank value (including `false`; the variable is gone).
2. **`agent-home/mcp/server.js`**
   - Delete `directWrites` and the development-only direct path in `proposed()`.
   - Log `vet-clinic-mcp: <MCP_DIRECT_WRITES_REMOVED>` once at startup when the variable is set, and ignore it.
   - `proposed()`: an unscoped call records a durable `denied` outcome (`reason: "clinic_required"`) and throws the
     exposed `MCP_WRITE_NEEDS_CLINIC` error, in every mode.
   - `bulk_intake`: the same refusal, **before** the content is parsed, so no upload content is processed without a
     clinic identity. The unscoped `planIntake` branch is removed.
   - `developmentMode` is no longer needed by the MCP server; the `operatingMode` import goes.
3. **Docs:** `SKILL.md` ("Local development" replaces the opt-in section), README MCP section, runbook mode table,
   `deprecations.md` row 3 and its reasoning section, `.env.example` line 8.

## Tests (TDD)
New `test/mcp-direct-writes-removed.test.js`:
- **Unit:** the predicate and messages (value-free, name the replacement); `productionProblems` no longer lists the
  variable.
- **Integration (real stdio MCP process, real SQLite):** each write tool × {development, production, no `VET_MODE`}
  × {variable unset, `true`} is refused with the replacement message; lists unchanged; a durable `denied` outcome;
  the startup error appears exactly once when set and never otherwise; reads still work.
- **End-to-end (real MCP process, real app over HTTP, OIDC staff sign-in):** with `VET_MCP_DIRECT_WRITES=true` and
  `VET_MODE=development`, a clinic-scoped upsert is pending in the staff queue, nothing is saved, approval saves it.

Existing tests updated to cover refusal or the approval path instead of direct writes:
`test/mcp-approval.test.js`, `test/production-mode-integration.test.js`, `test/production-mode-unit.test.js`,
`test/production-mode-e2e.test.js`, `test/public-error-e2e.test.js`.

## Risks
- Developers lose the unscoped local shortcut; SKILL.md and the README give the replacement steps.
- `agent-home` change: both eval replays must stay at threshold.
