# Convergence for #254

[Issue #254](https://github.com/jbaker7989/VetManagementService/issues/254) · [Spec](spec.md) · [Plan](plan.md) · [Tasks](tasks.md)

All four acceptance criteria pass on the local Round 1 candidate. The production implementation was already present in `6f04dc0056466f3ee74b2a81e3744fa5869bd35a`. The story changes are tests and Spec Kit artifacts. The test checkpoint is `331a4ca893ead9695e44be7bc0eaa149adb3c916`, based on `e2a83dcfe0152d313acc00b8fd73c0ccb9194bf8`. The Orca worker kept its isolated `jbaker7989/bug-254-owner` branch because `rounds-17-18-plan` is checked out in another worktree at the same base.

## Acceptance criteria

| AC | Code and test evidence |
| --- | --- |
| AC1 | `lib/agents/handoff.js` calls `normalizeActor` at `root()`, projects `type`, `id`, `clinicId`, and `role` into a frozen object, and carries that snapshot and the run ID into each issued child. `authorizeHandoff`, the message writer, and the refusal writer all read the issued identity. `lib/agentMessages.js` and `lib/store.js` validate and persist that initiator, with one linked audit event per message. All three test levels verify the snapshot contract. |
| AC2 | The `254 unit AC1/AC2` case lets the caller change role, clinic, and scopes. The Rx decision and refusal attribution stay tied to the original actor and run. The copy is independent, frozen, and limited to the four approved fields. |
| AC3 | The `254 integration AC1/AC3` cases use real SQLite and PostgreSQL authorities. A mutable service actor cannot make the listed Rx hop run or stop the allowed bill hop. Four messages and their four linked audit events retain all identity fields and the run ID. The single Rx refusal has the same attribution, with no Rx message. |
| AC4 | The `254 e2e AC1/AC4` case approves a visit close through signed-in staff HTTP, then reads the worker's `visit.closed` draft and the admin conversation. Forged runner arguments do not reach a bound envelope. The listed Rx request is refused before the model runs, and the messages and refusals share the original workflow identity and run ID. |

## Test runs

2026-12-29 · Node `v24.20.0` · npm `12.1.0` · Specify `1.0.13` · PostgreSQL `16.15` in a disposable TLS-enabled `postgres:16` container on a random loopback port. The worktree's installed dependencies were used. The story runs used `env -i` with `PATH`, `TMPDIR`, a temporary `HOME`, and the two PostgreSQL fixture variables. Historical replays used `env -u VET_EVAL_API_KEY -u OPENAI_API_KEY -u ANTHROPIC_API_KEY` with the same fixtures. All model paths used scripted fixtures.

| Run | Tested tree | Exit | Passed | Failed | Skipped |
| --- | --- | ---: | ---: | ---: | ---: |
| Historical review red | `e2a83dc` with `619361f:lib/agents/handoff.js` | 1 | 2 | 4 | 0 |
| Historical E2E red control | Same archive and pre-fix engine | 0 | 2 | 0 | 0 |
| Historical handoff green | `e2a83dc` | 0 | 24 | 0 | 0 |
| Historical adjacent green | `e2a83dc` | 0 | 81 | 0 | 0 |
| #254 red | `e2a83dc` plus `331a4ca` tests and raw root identity | 1 | 1 | 3 | 0 |
| #254 green | `331a4ca` | 0 | 4 | 0 | 0 |
| Focused handoff and migration | `331a4ca` | 0 | 28 | 0 | 0 |

### Commands

Issue read, from the isolated worktree.

```sh
gh issue view 254 --repo jbaker7989/VetManagementService --json state,updatedAt,assignees,body,url,title
```

Historical replays used an isolated archive of `e2a83dc` with its original tests and the worktree's `node_modules` linked into the archive. For red, the only source substitution was `git show 619361f:lib/agents/handoff.js`. Both red commands ran in the archive. Both green commands ran on the unchanged `e2a83dc` worktree.

```sh
node --test --test-name-pattern="56 review" test/agent-handoff-unit.test.js test/agent-handoff-integration.test.js
node --test test/agent-handoff-e2e.test.js
node --test test/agent-handoff-unit.test.js test/agent-handoff-integration.test.js test/agent-handoff-e2e.test.js
node --test --test-concurrency=1 test/migrate-sqlite-to-pg-integration.test.js test/migrate-sqlite-to-pg-e2e.test.js test/storage-contract/authority.test.js test/retention-integration.test.js test/retention-unit.test.js test/multi-agent-rx.test.js test/ma-autonomy.test.js test/ma-autonomy-e2e.test.js test/ha09-provider-outage-integration.test.js
```

For story red, the tests at `331a4ca` were extracted over the `e2a83dc` archive using `git archive`. The command below overwrote the archive's engine copy so the root envelope retained the caller's identity. Actor validation and #255's clinic gate were present. The filtered suite ran first against that archive and then against the committed candidate with the snapshot. The final command ran on the committed candidate.

```sh
git show e2a83dc:lib/agents/handoff.js | sed 's/initiator: snapshot, runId/initiator, runId/' > /tmp/vet-254-evidence/lib/agents/handoff.js
node --test --test-name-pattern='254 (unit|integration|e2e)' test/agent-handoff-unit.test.js test/agent-handoff-integration.test.js test/agent-handoff-e2e.test.js
node --test test/agent-handoff-unit.test.js test/agent-handoff-integration.test.js test/agent-handoff-e2e.test.js test/pg-migration-order.test.js
git diff --check e2a83dc HEAD
git diff --exit-code e2a83dc HEAD -- lib server.js
```

[Red evidence](evidence/red.log) records the old Rx authorization and the allowed bill hop being denied after caller mutation. The worker-entry test passed as a baseline control because the adapter already withheld trusted identity from the model. In the initial story run, the integration variant also exposed an audit-clinic mismatch on the root reply. The final fixture confines the foreign clinic mutation to the nested bill attempt so the direct permission assertions report both outcomes. [Green evidence](evidence/green.log) covers one unit, two real-store integration cases, and one E2E. [Regression evidence](evidence/refactor.log) records the focused suite. No production refactor was needed.

## Spec Kit and round handoff

Applied the installed Spec Kit clarify, checklist, analyze, and converge command prompts directly in the worker. The CLI exposes the prompts via `specify artifact list --json` and has no project agent integration installed. The bundled `check-prerequisites.sh --json --require-spec --require-tasks --include-tasks` completed with `SPECIFY_FEATURE_DIRECTORY=specs/254-handoff-identity` and `SPECIFY_FEATURE_NO_PERSIST=1`. Each criterion has matching code and test evidence. The story has no remaining implementation task.

The focused migration suite validates this candidate's historical `008-agent-hops.sql` and fixture `007-chat-transcripts.sql`. `git diff --name-status e2a83dc origin/main -- lib/storage/migrations/pg` shows that `origin/main` at `87026260` contains shipped `007-chat-transcripts.sql` and `009-migration-compatibility.sql`, which are absent from this candidate. The ordered-prefix migration work against the shipped ledger, previous-release checks, and the combined Round 1 gate remain coordinator integration work.

## Round 25 convergence on current main

2027-01-01 · Base `6e1b6ef0343b0fa32905b2ed2681bf44296f072b` · Node `v24.20.0` · npm `12.1.0` · Specify `1.0.13` · PostgreSQL `16.15`. The review used `docs/plans/story-remediation-round-25.md` from the coordinator's main checkout. Test identifiers follow the live issue. The existing root projection passes the new mutation regression. On the same base, the new claim test found that a principal with no ID could authorize a hop, and both store tests found that an invalid envelope could supply refusal attribution. Authorization now requires a valid staff or service ID, and the refusal path only trusts issued envelope fields.

| Run | Exit | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: | ---: |
| First-hop red with the caller identity reference restored | 1 | 0 | 1 | 0 |
| Current-main red with PostgreSQL enabled | 1 | 5 | 3 | 0 |
| Current patch, issue-filtered | 0 | 8 | 0 | 0 |
| Focused handoff and migration suite | 0 | 63 | 0 | 0 |
| Adjacent automation, switch, Rx, and audit suites | 0 | 149 | 0 | 0 |

The first-hop red reached authorization and refused the original veterinarian with `clinic_mismatch` after the caller changed the source clinic. On current main the first-hop and authenticated Re-run cases passed as controls. The incomplete actor unit and invalid-refusal checks on both real stores failed as expected. All five new cases pass on the patch, including two real-store variants. The focused run also covers the existing authenticated visit-close path and clinic-binding regressions.

### Commands

The isolated first-hop replay carried the baseline and one edited test file. The source substitution was scoped to the root envelope's identity reference.

```sh
red_dir=$(mktemp -d /tmp/vet-254-round25.XXXXXX)
git archive HEAD | tar -x -C "$red_dir"
ln -s "$PWD/node_modules" "$red_dir/node_modules"
cp test/agent-handoff-unit.test.js "$red_dir/test/"
sed 's/initiator: snapshot, runId/initiator, runId/' lib/agents/handoff.js > "$red_dir/lib/agents/handoff.js"
cd "$red_dir"
env -u VET_EVAL_API_KEY -u OPENAI_API_KEY -u ANTHROPIC_API_KEY node --test --test-name-pattern='^254 unit AC1/AC2: role, clinic' test/agent-handoff-unit.test.js
```

The worktree commands used the following disposable PostgreSQL fixture. Resolve the mapped port before rerunning. The recorded port was `56302`.

```sh
docker run --detach --rm --name vet-254-round25-pg -e POSTGRES_PASSWORD=postgres-test-only -p 127.0.0.1::5432 postgres:16
docker port vet-254-round25-pg 5432
docker exec vet-254-round25-pg pg_isready -U postgres
docker exec vet-254-round25-pg psql -U postgres -Atc 'SHOW server_version'

env -u VET_EVAL_API_KEY -u OPENAI_API_KEY -u ANTHROPIC_API_KEY VET_PG_TEST_URL=postgres://postgres:postgres-test-only@127.0.0.1:56302/postgres node --test --test-name-pattern='^254 (unit|integration|e2e)' test/agent-handoff-{unit,integration,e2e}.test.js
env -u VET_EVAL_API_KEY -u OPENAI_API_KEY -u ANTHROPIC_API_KEY VET_PG_TEST_URL=postgres://postgres:postgres-test-only@127.0.0.1:56302/postgres node --test test/agent-handoff-{unit,integration,e2e}.test.js test/pg-migration-order.test.js
env -u VET_EVAL_API_KEY -u OPENAI_API_KEY -u ANTHROPIC_API_KEY VET_PG_TEST_URL=postgres://postgres:postgres-test-only@127.0.0.1:56302/postgres node --test --test-concurrency=1 test/ma15-{durable-triggers,durable-triggers-e2e,recovery}.test.js test/ma16-{switches-unit,switches-integration,switches-e2e,ma15-integration}.test.js test/{multi-agent-rx,ma-autonomy,ma-autonomy-e2e,audit-history-unit,audit-history-integration}.test.js

git diff --check
git diff --stat
git diff -- lib/agents/handoff.js test/agent-handoff-{unit,integration,e2e}.test.js
```

Spec Kit's clarify, checklist, analyze, and converge prompts were applied directly. The prerequisites script returned the issue feature directory and required tasks with `SPECIFY_FEATURE_DIRECTORY=specs/254-handoff-identity` and `SPECIFY_FEATURE_NO_PERSIST=1`. The worktree's template resolver could not find a project checklist template, so the checklist used the template shipped with Specify `1.0.13`. Implementation and tests map to AC1–AC4 through T07–T10. The final diff was reviewed for the trust boundary, clinic policy, retry behavior, and stored attribution.
