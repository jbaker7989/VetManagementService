# Convergence: #56 MA-14

## Acceptance review

- **AC1 allowlist and audited refusal.** `lib/agents/handoff.js` `authorizeHandoff` permits an agent→agent hop only when the callee is in the caller's registry `callees`. Unknown agents, self-calls, forged (non-engine-issued) envelopes, switched-off callees (MA-16 `getAgentSwitch`) and hops started from a hop that already ended are refused. Each refusal writes one `agent.handoff_refused` audit event (`denied`; reason, fromAgent, toAgent and depth codes only; run id and initiator). Nothing is sent, so no `agent_messages` row is written. A message log failure stops the hop before the callee runs. Covered by unit AC1, integration "refused, audited and never sent", "log failure", "switched off", and E2E (`pair_not_allowed` visible to the runner, audited, absent from the conversation).
- **AC2 depth 2 and cycles.** Route or worker is depth 0, the first agent is depth 1, and its callee is depth 2. A depth-3 hop is refused (`depth_exceeded`), and a callee already on the chain is refused (`cycle`) even when both pairs are allowed (visit-summary ⇄ bill-draft in the fixture). Malformed depth and chain are refused as `invalid`. Covered by unit AC2 (depth 0/1/2/3, non-integer, mismatched chain), integration and E2E.
- **AC3 hop log and tree.** `agent_messages` gains nullable `parent_message_id` and `depth`: SQLite in place via additive `ALTER TABLE ... ADD COLUMN`, PostgreSQL via migration `008-agent-hops.sql` with a CHECK of 1..2. The hash covers the fields only when set, so pre-#56 rows keep their hashes and read back with no hop fields. Validation requires depth 1..2, a token parent, and a missing parent only on depth-1 requests. Ask Rx and workflow draft rows are now depth-1 hops. The archive allowlist, the authority/SQLite retained sources, record projection and the archive verifier carry the columns, and records archived before #56 (legacy 12-column) still verify. The MA-12 viewer indents depth-2 hops and shows "Hop depth N · Parent message: id". Legacy rows render unchanged. Covered by unit AC3 (validation, legacy canonical bytes), integration (tree persisted, in-place upgrade of a pre-#56 file, archive round-trip and re-hash, legacy record accepted) on SQLite and PostgreSQL, E2E admin API tree (staff 403), and the browser hop-tree test.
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

- A SQLite authority file that no #56 process has opened has no hop columns. This is now covered with real pre-#56 bytes (`test/fixtures/pre56/authority.sqlite`, written by commit 82cb302 code via `generate.mjs`). The read-only archive source yields NULL hop fields and unchanged hashes without writing the file, and sqlite→pg migration copies it with matching counts, checksums and chain, NULL hop columns, unchanged source bytes, and archive re-hash on PostgreSQL. Both tests passed on the first run, so this was a coverage gap, not a defect.
- PostgreSQL deployments must run migration 008 before #56 code writes hop rows, and the existing migration-checksum readiness check enforces this. The archive-reader role keeps table-level SELECT, so no grant change is needed.
- Browser runs depend on host load (#243). They passed 4/4 locally, and CI must confirm them on the integrated revision.
- Hop timeouts rely on the callee honoring its abort signal. A non-cooperating callee gets a 2 s grace, then is abandoned. Its result and any later hand-off are refused and never logged, but its process work may continue briefly.
- Since there are no shipped pairs, the issue's own example (summary → Rx) remains unshippable by design under AC4 for service-initiated runs. A product decision is needed before #61 adds real pairs.

## Review follow-up (coordinator findings 1–3; bugs #254 and #255)

1. **Initiator snapshot (#254).** `root()` now validates the initiator with `normalizeActor` and keeps a frozen copy of only `type`, `id`, `clinicId` and `role`. Before the fix, a caller that mutated its own object mid-chain (service → staff veterinarian) reached the veterinarian-only Rx callee (red: `[ 'rx ran', 'lines' ]`). It is now refused (`initiator_not_permitted`), and every row and refusal keeps the snapshot.
2. **Fail closed in a bound clinic (#255).** `initiatorMayUse` and `authorizeHandoff` require `initiator.clinicId === clinicId` whenever the engine is clinic-bound. A missing, empty or other clinic is refused as `clinic_mismatch`, and the unverified initiator is not attributed in the refusal audit. Unbound local-development engines are unchanged. Red: a null-clinic veterinarian was accepted, and the integration "Missing expected rejection".
3. **Legacy migration.** See Unresolved risks (now covered).

Bug acceptance mapping:

- **#254.** Root-time frozen snapshot of approved fields: unit "root() snapshots the trusted identity" (original mutated after root, refused, nothing logged, audit carries the snapshot). Integration: escalation mid-chain is refused, and all 4 rows and the refusal keep `agent-workflow`. End-to-end: in the visit-close worker test, the model runner receives only `agentId, depth, handoff, meter, prompt, signal` (no initiator or envelope), and a forged initiator and run id written into its arguments reach no row or refusal.
- **#255.** Unit: a missing (null, undefined or empty) or different clinic is refused as `clinic_mismatch` for staff and service, same-clinic staff and service still pass, and unbound engines are unchanged. Datastore integration: a north-bound engine refuses and audits null and `south` initiators with no row written and the unverified initiator not attributed. Normal entry end-to-end: a worker carrying `south` into a north-bound clinic makes no model call and logs no hop, and the identical `north` worker drafts. The normal worker builds its initiator from its own clinic, so a missing clinic id cannot be produced through that entry. At normal entry the mismatch is stopped by the storage binding when the run starts (before the hand-off gate).
- **Red-first note.** The unit and integration tests failed on 619361f (4 failures). The two legacy-bytes tests and the two E2E additions passed on 619361f too (recorded in `review-red.log`), because those paths were not defective: the defects were reachable only through the hand-off engine API.

Evidence: `evidence/review-red.log` (6 tests: 4 failed for findings 1–2, 2 legacy-bytes tests passed), `evidence/review-green.log` (final 24/24 handoff tests with PostgreSQL 16.15; 81/81 migration, storage-contract, retention, Rx, autonomy and provider-outage suites), `evidence/review-npm-test.log` (full `npm test -- --test-concurrency=1` before the E2E-only additions: 1742 tests, 1697 passed, 0 failed, 45 skipped, exit 0). One existing unit assertion required the logged initiator to be the caller's object by reference. It now asserts the frozen root snapshot, deep equality, and that the snapshot is frozen and cannot be mutated.

## Integration follow-up: migration number (008) with #253

#253 (HA-04 #180, branch `r16-180`) ships `lib/storage/migrations/pg/007-chat-transcripts.sql`, so the hop migration is now `008-agent-hops.sql`. The #253 branch is untouched. `test/fixtures/pg-migrations-253/007-chat-transcripts.sql` is a byte-identical copy (git blob `3aca1992…`, checked by the test), used only to exercise the combined set before integration. Once #253 lands, the test uses the shipped file and requires it to be unchanged. `migratePostgres` gained a test-only `migrationsUrl` seam; deployments and `ready()` use the shipped set.

`test/pg-migration-order.test.js` covers three things. The hop migration is 008, nothing else uses 007, and the combined set has unique numbers ending `007-chat-transcripts, 008-agent-hops`. On PostgreSQL, a fresh schema applies both in that order, exactly once, across replays. And when #56 is deployed first and #253's 007 arrives later, both are applied exactly once. Red on 6f04dc0: 4 of 5 failed (`evidence/migration-order-red.log`). One of the four was the existing `test/batch138142-grants-integration.test.js` replay test, which 619361f had already broken by asserting the last migration was 006. It was missed because that PG-gated file was not in the earlier PostgreSQL run. Green: 89/89 (`evidence/migration-order-green.log`): the order and batch tests plus the PostgreSQL authority, storage-contract, sqlite→pg migration, archive-reader and hand-off suites. Per coordinator instruction, the broad PG-gated suite was not run here, and Codex runs the integrated full suite.

Integration note: #253 changes the same `batch138142` line to `007-chat-transcripts.sql`. The merged value must be `008-agent-hops.sql`.

## Completion

The story code, spec and evidence are committed on branch `r17-56`. The issue stays open. Coordinator validation and CI on the integrated revision are still pending.
