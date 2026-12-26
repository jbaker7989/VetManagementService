# Converge: DEP-03, remove `VET_MCP_DIRECT_WRITES` (#208)

## AC → evidence

| AC | Status | Tests |
|---|---|---|
| AC1 no unscoped MCP write, in any mode | Met. `requireClinic` in `agent-home/mcp/server.js` runs first in both upserts and in `bulk_intake` (before parsing), records a durable `denied` outcome (reason `unauthenticated`) and throws the exposed `MCP_WRITE_NEEDS_CLINIC`. The direct `store.upsert*` path and the unscoped `planIntake` branch are gone. | unit "the refusal and the startup error name the replacement"; integration "every unscoped MCP write is refused" × 6 (development, production, no `VET_MODE` × variable unset/`true`); `production-mode-integration` AC4 matrices (development added); `public-error-e2e` AC1 (refusal text, unscoped bulk content never echoed) |
| AC2 the variable logs one error and is ignored | Met. `mcpDirectWritesSet` (any non-blank value) → one stderr line `vet-clinic-mcp: VET_MCP_DIRECT_WRITES has been removed and is ignored: …`, naming the four clinic-scoped settings and SKILL.md, never the value. | unit "the removed-variable check"; integration matrix (exactly one line when set, none when unset); integration "never echoes the variable's value"; e2e AC2/AC3; `mcp-approval` "the removed local opt-in no longer allows direct writes" |
| AC3 clinic-scoped proposals still reach the queue | Met. Unchanged `awaitIntegrationProposal` path. | e2e "with the old variable set, a clinic-scoped MCP upsert still waits in the staff queue and saves only on approval" (new); existing `mcp-approval` e2e "real scoped MCP prescription approve/reject goes through OIDC staff queue"; discount schema test moved onto the approval path |
| AC4 redundant production check gone | Met. `directMcpWritesRequested` and its `productionProblems` entry are removed. | unit AC4 (new); `production-mode-unit` AC2; `production-mode-e2e` AC2 (stderr no longer names the variable) |
| AC5 docs | Met. `deprecations.md` row 3 **Removed** (round 11) plus a "Removed in round 11" list; `.env.example` line 8; README MCP section; SKILL.md "No clinic identity: writes are refused" and "Local development" (5 steps: clinic ID, local machine credential, dev-mode app with a dev OIDC issuer, MCP env, sign in and approve); runbook mode table. | Review |

Three levels (constitution III): unit, integration and end-to-end tests are all in `test/mcp-direct-writes-removed.test.js`.

## Evidence
- `evidence/red.log`: the 11 new tests before implementing, 11/11 failing for the expected reasons (missing exports, the old
  "Upserts require VET_MCP_DIRECT_WRITES=true" text, no startup error).
- `evidence/mutation.log`: the old direct `store.upsertPatient` call put back in `proposed()`, file restored afterwards. 6/11
  fail (every integration matrix case).
- `evidence/green.log`: suite results (below).

## Decisions and interpretations
- **Clinic-scoped `bulk_intake` keeps #78's design.** Under `upload` it commits non-sensitive rows; rows with `isActive`,
  `deathDate`, `medications` or `costs` are skipped as needing a staff proposal. #208 adds the clinic-identity requirement.
  It does not turn bulk intake into proposals: #78 decided that, and the issue's criterion is about upserts.
- **The unscoped refusal comes before parsing**, so a process without a clinic identity never processes uploaded rows.
  The parse errors ("Content is not valid JSON", "No records found in file") are now tested clinic-scoped.
- **Audit reason `unauthenticated`**, not a new `clinic_required` code. `METADATA_REASONS` (`lib/auditEvents.js`) is a closed
  vocabulary outside this item's files, and "no clinic identity" fits `unauthenticated`.
- **"Set" means any non-blank value, `false` included.** The variable does nothing any more, so any value is a leftover to report.
- **The web server does not log the variable.** It never read it except for the production check this story removes, and
  `server.js` and `lib/startupGuard.js` are not in this item's files. The MCP server, which is the only process that
  ever honoured it, logs the error.
- **The #87 follow-up test changed meaning.** It checked that the store's id-only error reached the client through a
  direct write. That path no longer exists, so the test now checks the fixed refusal and that nothing changes. The
  approval-API fixed-text half is unchanged.
- **`test/zod4-e2e.test.js` (outside the named list)** used unscoped `bulk_intake` for the 100,000-row limit. Its MCP
  process is now clinic-scoped (two env vars), and its assertions are unchanged. It was one of "the existing tests
  that relied on" the removed mode.

## Not done
- `docs/security/aud-001-oidc-setup.md` lines 35–38 repeat the runbook's mode table, including the old "Unscoped MCP direct
  writes" column. That file is not in this item's list, so it was left for the coordinator to decide.

## Results
See `evidence/green.log`.
- `npm test` on PostgreSQL 16: 1460 tests. Default concurrency, host load average about 56: 1458 pass, 1 fail and 1
  cancelled, both timing. `eval-replay` hit its 180 s CLI limit and a `zod4-unit` 2 s budget took 8.6 s. Rerun alone:
  zod4-unit 16/16 and eval-replay 4/4 (96 s).
- `--test-concurrency=2` on PostgreSQL 16: 1460 tests, 1459 pass, 1 fail. The failure was a transient `read ECONNRESET` in
  `test/ma-autonomy-e2e.test.js`, which doesn't use MCP. Rerun alone: 4/4.
- Clinical replay PASS (capture 100%, safety 100%, 36 cases). Rx replay PASS (24 cases).
- `npm run test:docker`: 28/28.
- No browser suite: this item changes no UI.
