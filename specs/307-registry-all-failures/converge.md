# Converge for #307

Branch `r30/307-registry-all-failures` from `r30/plan` (`6db284e`). The red commit is `331e435` and the implementation commit is `46cbb2b`.

## Reproduction

Both `node server.js` and `node agent-home/mcp/server.js` exited 1 and printed only `agents/alpha/agent.json` with `invalid_json` on the plan base. The synthetic `agents/beta/agent.json` had a separate unknown tool. Both entry points now print the `invalid_json` line and the `unknown_tool at allowedTools[0]` line in order before exiting 1. Stdout was empty in both runs. [Fixture](evidence/reproduce.mjs) · [Plan base output](evidence/reproduction.log) · [Fixed output](evidence/reproduction-after.log)

## Acceptance coverage

All new tests are in `test/registry-startup-diagnostic.test.js`.

| AC | Unit | Integration | End-to-end |
| --- | --- | --- | --- |
| AC1 | Sorted entry diagnostics for 2, 20 and 50 failures, a 20-item cap with the omitted count, directory-level termination and exact single-error formatting | Real files exercise value-free error details and cross-file validation after local checks pass, with one error per file | Both server entry points print exactly two reviewed lines, omit values and stacks, leave stdout empty, and exit 1 |
| AC2 | Both invalid entries appear in one bounded diagnostic | Two malformed `agent.json` files produce the expected structured failures and diagnostic lines | The HTTP and MCP entry points each refuse the same two malformed files with both exact messages and exit 1 |

## Verification and scope

- Red recorded 24 passes and 9 failures. Green recorded 33 passes. Counts include parent tests and subtests. [Red log](evidence/red.log) · [Green log](evidence/green.log)
- The nine-file gate recorded 121 passes, zero failures and six pre-existing PostgreSQL skips. The audit gate and diff check passed. [Commands and counts](evidence/gates.log)
- The consistency review matched both verbatim criteria to the implementation and tests. #279 and #306 assertions passed. The clinical and Rx behaviour digest lists exclude the registry.
- Reporting stops at the first check within each file. Cross-file checks run after a complete local pass. The first 20 file diagnostics use the established format and a further line counts omissions.
- Changes outside the production module are limited to `test/registry-startup-diagnostic.test.js` and the Spec Kit artifacts and evidence in this directory.
- No new findings remain open. The round integration and independent validation are pending with the coordinator.
