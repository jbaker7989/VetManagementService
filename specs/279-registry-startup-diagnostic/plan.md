# Plan: #279

## Design

- `lib/agents/registry.js`
  - `AGENT_REGISTRY_REASONS`: frozen closed vocabulary (12 codes, see `clarify.md`).
  - `AgentRegistryError(reason, file, at)`: refuses unknown reasons, builds the reviewed message, keeps `reason`, `file`,
    `at` and `exitCode` (1). No `cause`.
  - `safeIssuePath(path)`: keeps leading schema field names and integer indexes from a zod issue path.
  - `loadAgentRegistry()`: each check throws `AgentRegistryError` with its reason; `JSON.parse`, zod and file-system errors are
    translated, and their messages are dropped.
  - The module-level load calls `loadProcessRegistry()`: on an `AgentRegistryError` it writes `error.message` with
    `logError` and calls `process.exit(1)`. Any other error is rethrown unchanged.
- No change to `server.js`, the MCP server or any digest input: the guard runs where the registry loads, so every importer gets it.
- `docs/devops/production-runbook.md`: a short note on the diagnostic, the reasons and the exit code.

## Tests (new file `test/registry-startup-diagnostic.test.js`)

| Level | Test | AC |
| --- | --- | --- |
| Unit | each reason builds the reviewed one-line message, unknown reasons are refused, `safeIssuePath` drops file-supplied segments | AC1 |
| Integration | `loadAgentRegistry({ agentHome })` against a temp synthetic home, one malformed case per reason, each carrying a canary | AC1 |
| E2E | spawn `node server.js` in a copied tree with a malformed `agent.json` (invalid JSON and unknown tool): exit 1, stderr exactly one diagnostic line, no `at ` frames, no canary, not listening | AC1, AC2 |
| E2E | the same for `agent-home/mcp/server.js` | AC1 |

Existing #55 tests in `test/agent-registry.test.js` are updated to the closed reasons (see `clarify.md` item 7).
