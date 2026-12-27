# Convergence: #56 MA-14

## Acceptance review

- **AC1 allowlist and audited refusal.** `lib/agents/handoff.js` `authorizeHandoff` permits an agent→agent hop only when the callee is in the caller's registry `callees`. Unknown agents, self-calls, forged (non-engine-issued) envelopes, switched-off callees (MA-16 `getAgentSwitch`) and hops started from a hop that already ended are refused. Each refusal writes one `agent.handoff_refused` audit event (`denied`; reason, fromAgent, toAgent and depth codes only; run id and initiator). Nothing is sent, so no `agent_messages` row is written. A message log failure stops the hop before the callee runs. Covered by unit AC1, integration "refused, audited and never sent", "log failure", "switched off", and E2E (`pair_not_allowed` visible to the runner, audited, absent from the conversation).
- **AC2 depth 2 and cycles.** Route or worker is depth 0, the first agent is depth 1, and its callee is depth 2. A depth-3 hop is refused (`depth_exceeded`), and a callee already on the chain is refused (`cycle`) even when both pairs are allowed (visit-summary ⇄ bill-draft in the fixture). Malformed depth and chain are refused as `invalid`. Covered by unit AC2 (depth 0/1/2/3, non-integer, mismatched chain), integration and E2E.
- **AC3 hop log and tree.** `agent_messages` gains nullable `parent_message_id` and `depth`: SQLite in place via additive `ALTER TABLE ... ADD COLUMN`, PostgreSQL via migration `007-agent-hops.sql` with a CHECK of 1..2. The hash covers the fields only when set, so pre-#56 rows keep their hashes and read back with no hop fields. Validation requires depth 1..2, a token parent, and a missing parent only on depth-1 requests. Ask Rx and workflow draft rows are now depth-1 hops. The archive allowlist, the authority/SQLite retained sources, record projection and the archive verifier carry the columns, and records archived before #56 (legacy 12-column) still verify. The MA-12 viewer indents depth-2 hops and shows "Hop depth N · Parent message: id". Legacy rows render unchanged. Covered by unit AC3 (validation, legacy canonical bytes), integration (tree persisted, in-place upgrade of a pre-#56 file, archive round-trip and re-hash, legacy record accepted) on SQLite and PostgreSQL, E2E admin API tree (staff 403), and the browser hop-tree test.
- **AC4 attribution and no escalation.** Only `root()` takes an initiator. Every hop copies the root's frozen initiator and run id, and the runner cannot pass its own. `initiatorMayUse` intersects permission: staff need a callee role, the workflow service can use only event-triggered agents, and anonymous is allowed only without a clinic identity. A cross-clinic initiator is refused (`clinic_mismatch`). So the service-initiated chain cannot reach the veterinarian-only Rx agent (`initiator_not_permitted`) even though the pair is listed. Covered by unit AC4 ×2, integration and E2E (every row has one run id and the `agent-workflow` initiator; refusal events are bound to clinic `north`).
- **AC5 per-hop timeout and run budget.** Each hop races its own timer: the callee's `timeoutMs` (or the 120 s specialist default), capped by the run deadline (the root agent's timeout). On timeout the callee's signal aborts, a fixed error row is logged on that hop, and a late answer is discarded and never logged. The chain shares one `createBudgetMeter` from the root agent's registry budget. Exceeding it fails the hop with an error row, and an exhausted run refuses further hops (`budget_exhausted`). `runSpecialistModel` honors the signal and feeds the chain meter. Covered by unit AC5, integration (timeout, late hop after timeout, budget boundary) and E2E (hung callee recorded as `The bill-draft hand-off timed out.`).

## Verification (commands and results)

- Red: `node --test test/agent-handoff-unit.test.js test/agent-handoff-integration.test.js test/agent-handoff-e2e.test.js` gave 0 passed, 13 failed (missing module/functions, hop fields ignored, runner received no `handoff`). The browser hop-tree test failed with `failed:none,none,none,none`. See `evidence/red.log`.
- Focused: the same three files gave 17 tests, 16 passed, 0 failed, 1 skipped (PG variant without a URL) (`evidence/focused.log`). During development, 13 related existing files gave 119 tests, 118 passed, 0 failed, 1 skipped.
- PostgreSQL 16.15 (throwaway `postgres:16` container on a random loopback port, generated password redacted, container removed): 12 PG-backed files, 110/110 passed (`evidence/postgres.log`).
- Full: `npm test -- --test-concurrency=1` gave 1736 tests, 1692 passed, 0 failed, 0 cancelled, 44 skipped, exit 0 (`evidence/npm-test.log`).
- Rx replay: `npm run test:eval -- --suite rx --replay` passed 24/24 with every metric at 1 (`evidence/replay-rx.log`). The clinical replay ran inside the full suite (`test/eval-replay.test.js`, passed).
- Browser: `QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node --test test/browser/conversation-viewer.browser.test.js` passed 4/4 (3 existing plus the new hop-tree test) on the committed code, after host load dropped. Earlier reruns at load average about 245 failed every test, the unchanged existing ones included, only on Chrome's 30 s `--dump-dom` launch timeout (#243 flake). All runs are in `evidence/browser.log`.
- `git diff --check`: clean. Trailing whitespace was stripped from the evidence logs.

The first full run (`evidence/npm-test-initial.log`) found four real issues, all fixed before the final run:

1. The retention grep guard forbade any `ALTER TABLE` on a retained table. The guard now allows only `ALTER TABLE <retained> ADD COLUMN`. Every other ALTER (DROP/ALTER/RENAME COLUMN, DISABLE TRIGGER) is checked by new planted assertions and still refused.
2. Archive projection refused source rows lacking the new columns. Missing hop columns now project as null.
3. The storage contract expected legacy rows to read back unchanged. Hop fields are now present only when set.
4. The eval replay end-to-end test hit its 180 s limit under host load. It passed alone (172 s) and in the final full run.

## Scope and deviations

- No shipped registry pair was added (spec clarification 1). No agent has a hand-off tool today, so production behavior is unchanged apart from Ask Rx and workflow rows carrying depth 1 and parent. Pairs are exercised through a fixture registry (`test/helpers/handoffRegistry.js`).
- Existing-test change: `test/retention-integration.test.js` (grep guard narrowed to allow additive ADD COLUMN, with new negative and positive planted cases). This needs reviewer sign-off because it relaxes a security guard, even though only in the additive direction.
- `test/browser/conversation-viewer.browser.test.js` gained a `hops` fixture option and one new test. The three existing tests are unchanged.
- `agent_message_schema_version` stays 1. A bump would make `scripts/migrate-sqlite-to-pg.js` refuse targets as older, and the columns are additive on both adapters.
- #59 overlap avoided: no usage persistence. The chain meter reuses `lib/agents/budget.js`.

## Unresolved risks

- An operator who archives from, or migrates (sqlite→pg), a SQLite authority file that no #56 process has opened yet would read it without the hop columns. The retained source handles this with NULLs. The migration script selects `*` and maps through `tables.js`, which was not separately tested on an un-upgraded file.
- PostgreSQL deployments must run migration 007 before #56 code writes hop rows, and the existing migration-checksum readiness check enforces this. The archive-reader role keeps table-level SELECT, so no grant change is needed.
- Browser runs depend on host load (#243). They passed 4/4 locally, and CI must confirm them on the integrated revision.
- Hop timeouts rely on the callee honoring its abort signal. A non-cooperating callee gets a 2 s grace, then is abandoned. Its result and any later hand-off are refused and never logged, but its process work may continue briefly.
- Since there are no shipped pairs, the issue's own example (summary → Rx) remains unshippable by design under AC4 for service-initiated runs. A product decision is needed before #61 adds real pairs.

## Completion

The story code, spec and evidence are committed on branch `r17-56`. The issue stays open. Coordinator validation and CI on the integrated revision are still pending.
