# Converge #17

Toolchain: Node v24.20.0, npm 12.1.0, @modelcontextprotocol/sdk ^1.30.0. No LLM key or network is used, and all fixtures are synthetic.

## RED (before production change)
- `node --test test/agent-workflow-unit.test.js test/agent-workflow-integration.test.js test/agent-workflow-e2e.test.js`
  - `evidence/red.log`: 3 files fail with ERR_MODULE_NOT_FOUND (the new modules do not exist yet).
  - `evidence/red-behavior.log`: interface skeletons only, production unchanged; 0/15 pass.
- Bug-first failures:
  - MCP stdout corrupted by `bulk_intake` (`Unexpected token 'i', "intake: cr"... is not valid JSON`).
  - MCP keeps serving a north-bound volume with no VET_CLINIC_ID ("the server must stop instead of serving anonymously").

## GREEN
Lane plus #25 (6faff2a), applied in a throwaway local worktree and not committed in this lane:
- Focused, same command run 3 times: 15/15 pass each run, 0 fail, 0 skipped (`evidence/green-focused-with-25.log`).
- `npm test`: 215 tests, 215 pass, 0 fail, 0 skipped (`evidence/green-full-with-25.log`).
- `QA_CHROME=… npm run test:browser`: 10/10 pass (`evidence/browser-with-25.log`).

Lane only (this commit, without #25), `npm test`: 210 tests, 208 pass, 2 fail (`evidence/lane-only-without-25.log`).
- Both failures are MCP spawns hitting ERR_MODULE_NOT_FOUND for `lib/clinicBindingGuard.js`, the true #25 dependency: the new MCP E2E and the existing "AUD-001 integration attributes MCP stdio calls…".
- In this lane the guard E2E passes only because the process cannot load. It proves the guard genuinely (exit 1, `refusing to start (storage_unavailable)`) only once #25 is integrated.

Not run by this worker: `npm run test:docker`. The coordinator runs Docker and the integrated gates.

## Residual limits
- The pi agent SDK session is not driven by a live model in tests. A deterministic driver calls the real `createSessionTools` wrappers, so `agentSession.getOrCreateSession` run propagation is exercised only by type and shape, not by a live pi turn.
- The delivery outbox is a reusable boundary with no production caller and no real transport. Unsupported providers are inventoried; the synthetic transport is for tests and drills only.
- Recovery is bounded at 100,000 scanned events per start. If the budget is exhausted, it records a failure-outcome `workflow.recovery` and does not advance its checkpoint.
- MCP runs killed by SIGKILL stay unended; the web server does not close them, by design.
- Snapshot evidence is recorded every interval even when nothing changed (`recordCount:0`).
- `server.js` overlaps with #25's `ensureClinicBinding` block and #19's route registration (imports at top). Patches applied cleanly onto 6faff2a.
