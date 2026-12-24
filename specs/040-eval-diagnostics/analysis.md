# Preimplementation analyze

Specification, plan and tasks cover all issue AC with unit, real-boundary integration and normal-entry E2E evidence. No code or schema migration is assumed necessary beyond the explicit contract. Constitution gates remain mandatory including dependency maintenance.

Risks requiring explicit review: Exceptions/abort/incomplete callbacks need safe partial diagnostics. Bounds must apply while accumulating, not just at serialization. Symlink directories and no-clobber atomic publish need real filesystem tests.

Status: ready for RED-first development; final analysis and converge remain pending. No acceptance claimed by planning alone.


## Post-implementation analyze (worker)

All AC have distinct new unit, integration and E2E tests with RED and GREEN logs. Risks addressed: bounds at accumulation (collector) and serialization (`boundCaseDiagnostics`); partial-failure diagnostics over IPC; parent re-redaction with parent env secrets; symlink/alias/nested reference refusal before creation; link/rename atomic publish with temp cleanup. Residuals: directory-component TOCTOU between check and write is narrowed (re-check after mkdir and before rename) but not eliminated; free-text redaction is pattern-based and over-redacts; `eval/captures/` needs a .gitignore entry (shared file). Converge pending Codex gates.

## Review follow-up analyze (worker)

Codex's three blocking findings and five further concerns are each covered by a new RED-first regression (evidence/README.md). Remaining limits: directory safety is fail-closed checking, not descriptor-relative I/O (Node lacks openat/linkat); a double swap can strand an empty temp file in the other directory but cannot create or modify a reference file. Redaction is pattern-based. pi loads ancestor AGENTS.md/CLAUDE.md into every session's context (live and production via lib/agentSession.js); this is outside #40's files and is reported to Codex.

## Codex final local analyze

Requirements, clarified contracts, tasks, implementation and tests reconcile with the batch converge artifact. Each item has distinct NEW unit, real-boundary integration and normal-entry E2E coverage with RED evidence. Final independent Node 763, browser 27, Docker 19, clinical replay 36 and Rx replay 23 pass; security gate passes with one documented moderate advisory, no exception expansion. Review defects were sent to Claude and fixed RED-first. External publication/CI results are maintained separately before Complete.
