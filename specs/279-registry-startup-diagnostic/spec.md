# Spec: #279 a malformed agent registry file prints an uncaught stack trace at startup

**Issue:** [#279](https://github.com/jbaker7989/VetManagementService/issues/279) (P2, 1 point). **Round:** 23. **Branch:** `r23/279-registry-startup-diagnostic`, from `r23/plan` (`a8b3a3e`).

## Problem

`lib/agents/registry.js` builds the process registry when the module loads (`export const agentRegistry = loadAgentRegistry()`).
`server.js`, the MCP server (through `lib/store.js`), `scripts/eval.js` and the CLIs import it before any startup handler runs.
A malformed `agent-home/agents/<id>/agent.json` throws `Agent registry <id>/agent.json: <message>` with the original error as
`cause`, so Node prints an uncaught stack trace. The `JSON.parse` message and the registry's own messages quote the file's
contents (for example `Unexpected token 'C', ..."layName": CANARY-279"... is not valid JSON` and `unknown tool <name>`).

Proven on `r23/plan`: see `evidence/repro-before.log` (exit 1, 16 to 17 stderr lines, 8 to 9 `at` frames, canary printed).

## Acceptance criteria (verbatim from the issue)

- **AC1.** A malformed registry file stops startup with one reviewed diagnostic: the file, the reason and the exit code, with no stack trace and no file contents.
- **AC2.** A test starts `server.js` with a malformed synthetic registry and checks the exit code and stderr.

## Requirements

- **R1 (AC1).** Every registry validation failure is an `AgentRegistryError` with a reason from a closed vocabulary, the
  agent-home-relative file and, where useful, a value-free field path. Its message is the reviewed diagnostic and it has no `cause`.
- **R2 (AC1).** When the module-level load fails with an `AgentRegistryError`, the process writes exactly one line to stderr,
  `Agent registry: <file> is invalid (<reason>[ at <path>]); fix the file and restart`, and exits with code 1 (the startup
  convention of `lib/startupGuard.js`). No stack trace, `cause` text or file contents.
- **R3 (AC1).** The same guard covers every entry point that imports the registry (server, MCP server, eval and CLIs), because
  it lives where the registry is loaded.
- **R4 (AC2).** An end-to-end test starts `server.js` (and the MCP server) with a malformed synthetic registry and checks the
  exit code and that stderr is exactly the one diagnostic line, with no `at ` frames and no canary.
