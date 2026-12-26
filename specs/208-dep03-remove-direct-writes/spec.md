# Spec: DEP-03, remove `VET_MCP_DIRECT_WRITES` (#208)

**Issue:** [#208](https://github.com/jbaker7989/VetManagementService/issues/208) · **Feature:** #175 DEP-001 · **Depends on:** #190 (SEC-03a) · **Round:** 11 (Claude C)

## Story
As a clinic owner, I want every MCP write to go through staff approval, with no switch that bypasses it.

## Background
Round 10 (#190) refused unscoped MCP direct writes in production, but `VET_MODE=development` plus
`VET_MCP_DIRECT_WRITES=true` still let a local MCP client upsert records with no clinic identity and no staff
approval. Unscoped `bulk_intake` also committed rows directly in development. Deprecation row 3
(`deprecations.md`) names the replacement: clinic-scoped MCP proposals through the approval gate (#78).

## Acceptance criteria
- **AC1. No unscoped MCP write, in any mode.** Without a clinic identity (`VET_CLINIC_ID`), `upsert_patient`,
  `upsert_visit` and `bulk_intake` are refused in development, in production and with no `VET_MODE`. The refusal is
  value-free, names the replacement (clinic-scoped proposals through staff approval), and nothing is saved: the
  patient and visit lists are unchanged. Reads keep working.
- **AC2. Setting the variable logs one clear error and is ignored.** When `VET_MCP_DIRECT_WRITES` has any non-blank
  value, the MCP server logs exactly one startup error naming the replacement (and never the value), and writes are
  still refused (unscoped) or still proposed (clinic-scoped).
- **AC3. Clinic-scoped proposals still reach the approval queue.** A clinic-scoped MCP upsert creates a pending
  `source: integration` proposal and saves nothing until a signed-in staff member approves it; approval saves it.
  This holds when the old variable is also set.
- **AC4. The redundant production check is gone.** `productionProblems` no longer lists `VET_MCP_DIRECT_WRITES`
  (the MCP server can no longer honour it), so the web server's startup does not depend on it.
- **AC5. Docs.** `deprecations.md` row 3 is **Removed** (round 11); `.env.example` no longer mentions the variable;
  `agent-home/mcp/SKILL.md` and the README's MCP section describe local development with clinic-scoped proposals
  and a local machine credential; the runbook's mode table no longer offers unscoped direct writes.

- **AC6 (coordinator follow-up, consistent with #88). Bulk intake cannot change an existing patient's weight or owner
  contact details without staff approval.** A clinic-scoped `bulk_intake` row that updates an existing patient and
  changes `weightKg` or the owner's `phone`, `email` or `address` (compared with the current record) is skipped as
  "Needs a staff proposal for sensitive fields". Re-sending the current value is not a change. Rows creating a new
  patient are unaffected. Disguised or colliding keys cannot get round it. This holds on SQLite and PostgreSQL.

## Out of scope
- Clinic-scoped `bulk_intake` otherwise keeps #78's design: the `upload` permission commits non-sensitive rows, and rows
  that supply `isActive`, `deathDate`, `medications` or `costs` are skipped as needing a staff proposal.
- The web server (`server.js`) is not in this item's file list and never read the variable; it does not log it.
