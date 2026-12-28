# Converge: #279

**Branch:** `r23/279-registry-startup-diagnostic` from `r23/plan` (`a8b3a3e`).

## Reproduction (proven before the fix)

`evidence/repro.mjs` copies `lib/`, `server.js` and a synthetic `agent-home/` into a temp tree, breaks
`agents/clinic/agent.json` with a canary, and starts `node server.js`. On `r23/plan` (`evidence/repro-before.log`) both cases
exit 1 with an uncaught `Error: Agent registry clinic/agent.json: ...` plus its `[cause]`: 16 to 17 stderr lines, 8 to 9 `at`
frames, and the canary printed (`Unexpected token 'C', ..."layName": CANARY-279"... is not valid JSON`, `unknown tool
canary-279-synthetic`). The claimed mechanism is the actual one: the throw happens while modules are still loading.

After the fix (`evidence/repro-after.log`), each case prints one line, for example
`<timestamp> Agent registry: agents/clinic/agent.json is invalid (unknown_tool at allowedTools[5]); fix the file and restart`,
and exits 1, with no frames and no canary.

## Where the fix is, and why

`lib/agents/registry.js` is not a behaviour-digest input (`clarify.md` item 1), so the fix is in its error path:
`AgentRegistryError` with a closed reason, a value-free path and no `cause`, and a guarded module-level load that prints
the message once and calls `process.exit(1)`. Because the guard is where the registry loads, `server.js`, the MCP server
(through `lib/store.js`), `scripts/eval.js` and the CLIs all get it with no change of their own. Non-registry errors still
throw with their stack. `server.js` was not changed and no agent-home override was added: the existing #55 copied-tree seam is reused.

## AC to tests

| AC | Unit | Integration | E2E |
| --- | --- | --- | --- |
| AC1 one reviewed diagnostic (file, reason, exit code; no stack, no contents) | `#279 unit AC1` (12 reasons, message format, `exitCode` 1, no `cause`, unknown reason refused, `safeIssuePath`, one line) | `#279 integration AC1` (16 malformed homes covering all 12 reasons, each with a canary that never appears) | `#279 e2e AC1/AC2` (server), `#279 e2e AC1` (MCP server) |
| AC2 a test starts `server.js` with a malformed registry, checks exit code and stderr | | | `#279 e2e AC1/AC2`: exit 1, stderr exactly one diagnostic line, no `at ` frames, no canary, no `Node.js v`, not listening; plus the updated `55 e2e AC2` |

Updated existing tests (`test/agent-registry.test.js`): `55 unit AC1/2` now checks each case's closed reason and field path
and that the value is absent; `55 e2e AC2` checks the reviewed line and that `direct_database_write` is absent (`clarify.md` item 7).

## Evidence

- Red: `evidence/red.log` (commit `test: red tests for #279`): 7 tests, 1 pass, 6 fail, each for the expected reason.
- Green: `evidence/green.log`: 7 tests, 7 pass.
- Gates: `evidence/gates.log`.

## Findings not fixed

- **Low.** A symlinked `agent.json` (or agent directory) that points outside `agent-home` is still read. Instruction files are
  confined to `agent-home`, but the definition file isn't. Pre-existing; needs a host-file edit to reach.
- **Low.** The diagnostic reports the first failing check only, so an operator with several broken fields fixes them one restart at a time.
