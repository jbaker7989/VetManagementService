# Tasks: #279

- [x] T1 Prove the bug on `r23/plan` (`evidence/repro.mjs`, `evidence/repro-before.log`).
- [x] T2 Confirm `lib/agents/registry.js` is not a digest input (`clarify.md` item 1).
- [x] T3 Red: `test/registry-startup-diagnostic.test.js` unit (AC1), integration (AC1), e2e server (AC1, AC2), e2e MCP (AC1); update the #55 assertions to closed reasons; commit alone as `test: red tests for #279` with `evidence/red.log`.
- [x] T4 Green: `AgentRegistryError`, reason vocabulary, `safeIssuePath`, translated errors and the guarded module-level load in `lib/agents/registry.js`.
- [x] T5 Runbook note in `docs/devops/production-runbook.md`.
- [x] T6 `evidence/green.log`, `evidence/repro-after.log`, targeted gates in `evidence/gates.log`, `converge.md`.
