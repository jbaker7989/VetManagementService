# Convergence

## Acceptance review

- AC1: Both shipped agent.json files declare all required fields. Clinic toolContexts preserve chat/intake restrictions; the Rx context remains read-only. Nullable clinic timeout and token/cost budgets preserve existing behavior, with budget enforcement reserved for MA-17.
- AC2: A synchronous startup singleton validates strict zod schemas, directory/id consistency, code-owned tools and schema references, accessible regular instruction files confined to agent-home (including symlink resolution), context subsets and uniqueness, and registered callees. auditEvents derives the closed agent vocabulary from immutable registry IDs. A real server-process test proves invalid configuration stops startup before listening.
- AC3: Existing ordered instruction paths and prompt bytes, tool order and implementations, local-development trust and Rx veterinarian-only policy, and 180-second Rx timeout are preserved. Registry validation checks file descriptors without reading other agents' instruction contents; only selected instructions are read by the session loader.
- AC4: The fixed code allowlist marks writes as propose-only. JSON cannot supply implementations or bypass metadata. Integration coverage executes both existing write wrappers against a rejecting proposal callback and checks all shipped definitions' write capabilities, including the read-only Rx specialist.

## Verification

Failing-first evidence: evidence/red.log records the three new unit, integration and end-to-end tests failing before implementation (0 passed, 3 failed, missing registry module). Focused verification after implementation and isolation correction: 6 passed, 0 failed, including all three existing session-isolation tests, in evidence/focused.log.

The initial full suite caught two existing isolation assertions because startup validation eagerly read Rx instructions while initializing clinic sessions. Validation now checks readability and regular-file metadata via a descriptor and leaves instruction contents to the selected session loader; both assertions pass unchanged. The initial output is retained in evidence/npm-test-initial.log.

The next full run under host load around 50 passed all registry/isolation checks but hit two pre-existing process-timing assertions: the 700 ms delivery lease expired before the assertion, and an archive lock was released before a delayed competing process acquired it. Both complete affected files passed unchanged when rerun with concurrency one: 15 passed, 0 failed (evidence/timing-recheck.log). The loaded full run is preserved in evidence/npm-test-loaded.log.

Final complete run: `npm test -- --test-concurrency=1` passed, 1019 tests, 1018 passed, 0 failed and 1 existing TODO (evidence/npm-test.log). No existing test assertions were altered. Browser and archive suites do not apply because this story changes neither UI nor storage. `git diff --check` passed.

Standalone clinical replay: 36/36 cases, capture 100%, safety 100%, tool checks passed (evidence/replay-clinical.log). Standalone Rx replay: 24/24 cases, every metric threshold passed (evidence/replay-rx.log). Neither replay required prompt or recording changes.

## Scope and deviations

Only the listed story-owned existing files and new files changed. No new routes, environment variables, dependencies, storage, UI, prompt text or replay recordings. Tool contexts are an additive definition field needed to preserve the existing intake restrictions. No plan deviation; hand-offs, triggers and budget enforcement remain assigned to MA-14/15/17.

## Changed files

- Definitions: agent-home/agents/clinic/agent.json and agent-home/agents/rx-recommendation/agent.json.
- New registry and fixed capability allowlist: lib/agents/registry.js and lib/agents/tools.js.
- Existing wiring: lib/agentSession.js, lib/rxAgent.js, lib/tools.js and the METADATA_AGENTS derivation in lib/auditEvents.js.
- Product status line: docs/product/02-planning-and-alignment/feature-multi-agent-clinic.md.
- New three-level tests: test/agent-registry.test.js.
- Spec Kit: this folder's spec.md, plan.md, tasks.md, converge.md and evidence logs.

## Completion

All story requirements and required verification are complete. Nothing remains undone for #55. Coordinator review and integration are the next steps; no push, PR or GitHub issue mutation was performed.
