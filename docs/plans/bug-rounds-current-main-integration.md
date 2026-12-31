# Current-main integration of six agent bug stories

## Candidate and publication status

| Item | Value |
| --- | --- |
| Worktree | `/Users/jbaker/orca/workspaces/vet-agent-build/codex-current-main-six-stories` |
| Branch | `jbaker7989/codex-current-main-six-stories` |
| Current-main base and previous-release rehearsal ref | `87026260be40c646cbefa0ab0714e3fc517d3035` |
| Candidate code SHA | `995896e2cad641134b263c9e0e2dcca3c3d5d401` |
| Prerequisite merge | `a09a10a896dfb282fd727aacc8053d7f9e104e45`, with ordered parents `87026260be40c646cbefa0ab0714e3fc517d3035` and `e2a83dcfe0152d313acc00b8fd73c0ccb9194bf8` |
| Publication status | Held locally. #341, #340, two mixed-version PostgreSQL failures, and two supersession failures reproduced. The current PR evaluation conditions also require a deterministic-only route. |

The authoritative plan is `docs/plans/bug-rounds-next-six.md` at `35e348c47a991964f2933e74384b622614f6f32e`. `ea6a8b47b040fc4ed9f3f0a5d467e31d0773a0b2` is outside the candidate's ancestry. Its merge base with current main is `397714a`, with 193 main-side commits and 576 paths deleted in its tree compared with current main. The new candidate retains current main on its first-parent chain. No branch was pushed and all six issues remained open. `gh issue view <number> --repo jbaker7989/VetManagementService --json number,state,updatedAt,assignees,title,url,body` returned open and unassigned for all six stories, #340, and #341.

| Item | Source commits in order | Candidate commits in order |
| --- | --- | --- |
| Plan | `35e348c` | `94c0186` |
| #254 | `331a4ca`, `c0d783e` | `94ac6b0`, `cf0c471` |
| #256 | `61db5f4`, `e99379f`, `e9661d4`, `29a0a8a` | `afa8d77`, `f6223bc`, `f746c89`, `d9220c7` |
| #261 | `1767210`, `852c9de`, `66d9b8d`, `79cdd9c`, `c24719c` | `6940996`, `9266a5d`, `5c4f9f9`, `c5f13d4`, `67b9f3b` |
| #255 | `934913e`, `1401076`, `8dc3871` | `bad74f5`, `3e2258f`, `1c67944` |
| #257 | `5568679`, `181518c`, `2f8887c` | `dd67093`, `3588a43`, `4ffe51e` |
| #258 | `d417f13`, `8018e90`, `373f2ba` | `0450324`, `a253542`, `63e7db4` |
| Integration corrections | Storage contention, retained-data validation, browser and role fixtures, migration compatibility | `9a2b4c0`, `995896e` |

The cherry-pick trailers retain the full source SHAs. `79cdd9c`'s released-ledger test was already incorporated in the prerequisite merge. Its remaining recovery and expired-reservation test changes landed at `c5f13d4`. Reconciliation used relevant path diffs from the local current-main reference as examples, with the prior rejected tree excluded from the merge and cherry-picks. Historical evidence in the parent feature specs and the owner story specs describes the SHAs those authors actually ran.

## Diff against pinned current main

The code tree has 166 changed paths, 126 additions and 40 modifications, with 37,335 insertions and 183 deletions. There are no deleted, renamed, or mode-changed paths. Fifty-one added evidence logs account for 31,607 inserted lines. The review compared every modified path with `git diff origin/main HEAD`, and checked the deleted and renamed path lists independently.

| Modified paths | Intentional changes |
| --- | --- |
| `.env.example`, `docs/devops/autonomous-agents.md`, `docs/security/aud-016-http-route-inventory.md` | Describe the three-state switch, protected route changes, and deployment kill switch. |
| `lib/agentMessages.js`, `lib/archive/authorityRetainedSource.js`, `lib/archive/retainedRecords.js`, `lib/archive/verify.js`, `lib/storage/retainedTables.js`, `lib/storage/tables.js` | Carry depth and parent ID through persistence, archive, hash verification and SQLite-to-PostgreSQL copy. Legacy rows retain their hash and record shape. Only the two optional columns may be absent in the legacy SQLite projection. Missing required columns still fail closed. The main message-chain algorithm and store verifier remain in place. |
| `lib/agentSession.js`, `lib/agents/events.js`, `lib/agents/jobRecords.js`, `lib/agents/jobs.js`, `lib/agents/specialistSession.js`, `lib/rx/enablement.js`, `lib/rxAgent.js` | Add the trigger identity and handoff execution, recovery and switch ordering. Preserve main's model-data projection, owner/staff redaction, hidden diagnostics and provider selection. Apply the deployment kill switch to background agents and Rx; existing Rx enablement/evaluation rules still apply. |
| `lib/approvalGate.js`, `lib/auditEvents.js`, `lib/durableState.js`, `lib/pendingStore.js`, `lib/store.js`, `lib/workflowAudit.js` | Add scoped job and audit fields, original run proposal recovery, and same-writer admissions. Preserve main's local-entry approval metadata, turn-lease guard, audit allowlists, bound-clinic check, and controlled-substance correction API. |
| `lib/storage/authorityPort.js`, `lib/storage/postgresAuthority.js`, `lib/storage/sqliteAuthority.js` | Extend the paging port and persist hop fields. Keep main's migration compatibility, pool shutdown and archive-reader grants. Retry SQLite writer-lock acquisition with a bounded yield so two same-process authorities can make progress with async transactions. No transaction callback is retried after it starts. |
| `server.js`, `public/agents.js`, `public/app.js`, `public/styles.css` | #58 replaces the boolean `setAgentSwitch` store call and PUT body with `setAgentState`, `state`, and a closed `reason`. The `enabled` read projection stays available. Display pause, kill and completed-draft state and attribute message hops in the admin viewer. Staff identity and role checks still come from the server. |
| `scripts/compat-previous-release.sh`, `scripts/compat-release-hook.js`, `test/ha06-previous-release-e2e.test.js` | Run npm from the prior checkout and point every migration call in its unchanged PostgreSQL contract fixture at the candidate migrator. Rehearse just the compatibility bridge for the pre-bridge release, then rehearse additive DDL on the bridged release. |
| `test/browser/conversation-viewer.browser.test.js`, `test/ha09-provider-outage-e2e.test.js`, `test/ha09-provider-outage-integration.test.js`, `test/ma-autonomy-e2e.test.js`, `test/ma-autonomy.test.js`, `test/retention-integration.test.js`, `test/storage-contract/authority.test.js`, `test/storage-contract/clock-skew.test.js` | Extend or adapt main coverage to the hop and switch contracts. Existing staff and admin boundaries stay covered. The stale summary fixture uses a veterinarian so it reaches the intended conflict. The retention guard permits exactly the approved additive SQLite and PostgreSQL statements. |

`010-agent-hops.sql` follows the unchanged released migrations, including `007-chat-transcripts.sql` and `009-migration-compatibility.sql`. It adds two nullable columns with a `min-app-version: 1.0.0` header. The old inline database `CHECK` was removed from the proposed expansion to avoid validating historic rows or altering the append-only contract. Runtime input validation enforces the depth limit. The legacy `008` draft and its copied test fixture were present only on the prerequisite side and were omitted in favor of the released-prefix test.

No prior candidate settings, read-only skill fixture, storage guard, or wholesale migration backports were picked. `lib/agentSettings.js`, both model-privacy modules, the storage guard and its helpers, package scripts, migration policy modules, and `.github/workflows/` compare identically with current main. The compatibility edits above address specific reproduced failures against the new expansion and npm 12. The preliminary `63e7db4` focused run had 287 passes and four failures. Three SQLite failures returned busy on same-process concurrent close or Re-run writes; the fourth was a #255 historical fixture asserting an obsolete raw diagnostic. The newer #255 fixtures also assert the durable outcomes. Browser harness assets and labels were reconciled with the current application.

## Acceptance criteria exercised on the candidate

All six stories ran through distinct unit, real SQLite and PostgreSQL integration, and authenticated HTTP or scheduled-worker cases. The combined focused run reported **310 passed, 0 failed, 0 skipped**. Owner red checkpoints are historical evidence, with the integrated green results below tied to the candidate SHA.

| Story | Unit | SQLite and PostgreSQL integration | Normal-entry E2E |
| --- | --- | --- | --- |
| #254 | `agent-handoff-unit` mutates the caller actor and checks the frozen snapshot and refusal (AC1–AC2). | `agent-handoff-integration` checks allowed and refused hops, stored messages, and audit identity and run linkage (AC1, AC3). | `agent-handoff-e2e` drives visit close through the worker and verifies the bounded chain's identity (AC1, AC4). |
| #256 | `ma15-durable-triggers` matches the original job, agent, event, and run (AC1, AC3). | `ma15-recovery` cuts the proposal append, loses insert acknowledgement and the final job write, and checks the new-attempt control (AC1–AC3). | `ma15-durable-triggers-e2e` recovers the original durable proposal through the scheduled worker before the old worker resumes (AC1, AC3). |
| #261 | `ma16-switch-paging-unit` checks capped, empty, exact and invalid cursor pages (AC1, AC3–AC4). | `ma16-switch-paging-integration` checks full counts, rollback and isolated rows, both admission orderings, expiry and retry/deferral races (AC1–AC4). | `ma16-switch-paging-e2e` drives the admin PUT and worker after multi-page pause and Off, with eligible control work (AC1–AC4). |
| #255 | `agent-handoff-unit` checks missing, malformed and foreign identities and valid staff/service controls (AC1–AC3). | `agent-handoff-integration` checks store binding, safe refusal attribution, and messages only on allowed hops (AC1–AC3). | `agent-handoff-e2e` drives authenticated close and a scheduled worker with missing, foreign and matching clinic identity (AC1–AC3). |
| #257 | `ma15-durable-triggers` checks stable identity and attempt accounting when expired recovery is re-claimed (AC1–AC3). | `ma15-recovery` checks pre-commit failure, acknowledgement loss, last-attempt debt, intermediate crashes and conflicting audits (AC1–AC3). | `ma15-durable-triggers-e2e` checks durability before recovery and progress for an independent job while the original owes an audit (AC1–AC3). |
| #258 | `ma15-durable-triggers` checks due/backoff, source digest, attempt and provider behavior (AC1–AC3). | `ma15-recovery` checks concurrent first or deferred clicks and preserved debt; `ma16-ma15-integration` covers pause → retry → resume → staff Re-run (AC1–AC3). | `ma15-durable-triggers-e2e` checks prompt eligibility, one pending replacement, one open job under duplicate clicks, authorization, both switches and the Off-at-audit-barrier ordering (AC1–AC3). |

The Re-run/Off fix is the #258 owner change at `a253542`. In that transaction the authority checks the committed switch, chooses or updates the job, and appends the accepted request. The barrier case held the POST before that transaction, committed Off, then observed HTTP `409`, zero jobs, zero success events, and zero model calls. Admission and cancellation use the same serialized writer on both authorities.

## Correctness and publication review

- **#341 (P0), confirmed on this SHA on SQLite and PostgreSQL.** A deterministic barrier after worker A's real cancellation and before its proposal insert allowed B to take the expired lease and finish. After A resumed, there were two pending proposal IDs and two proposal events for different runs, with the job pointing to B's proposal. Checking ownership before `park()` leaves the actual insert unfenced. This separately tracked proposal publication defect remains a publication blocker. [#341](https://github.com/jbaker7989/VetManagementService/issues/341)
- **#340 (P1), confirmed on this SHA on SQLite at the actual 10,000-row cap.** With 10,000 older held jobs, an eligible Re-run stayed queued and `runOnce()` returned false with zero model calls. #261 pages the switch transaction, while `createDurableState.claim` still consumes one capped page. The worker claim scan needs a separate fix. [#340](https://github.com/jbaker7989/VetManagementService/issues/340)
- **Mixed-version hop integrity (P1), confirmed on real PostgreSQL.** The pinned-main adapter remained ready after `010`, then its store verifier rejected a valid depth-1 message written by the candidate. The candidate verifier accepted the same row. The compatibility suite exercises readiness and old writes to the expanded schema. New-format writes need deployment sequencing or a compatibility phase before the old verifier can safely share their authority.
- **Mixed-version pause (P1), confirmed on real PostgreSQL.** A pinned-main `createAgentJobs` instance claimed a job paused by the candidate and moved it from held to skipped because `held` still uses owner `open`. Switching back On did not restore it. The new state needs a representation old workers cannot claim, or a rollout that drains them before Pause is available.
- **Supersession preserves neither crash evidence nor the prior draft through a failed replacement.** Two deterministic SQLite probes confirmed the separate effects. After the first proposal insert committed without its event, a later visit-close trigger cancelled that row. Recovering the original job called the model again and replaced the newer draft. In a separate authorized Re-run, the prior draft was removed before an injected replacement-insert failure left the review queue empty. These findings affect the combined #256 recovery and #258 supersession contract even though the planned single-job and successful replacement cases passed.
- The handoff boundary resolves clinic identity from storage, copies root fields and preserves provenance on hops and refusals. Foreign workflow identity fails closed before model invocation. If such a worker cannot write its attempt audit, durable recovery retains the debt with a bounded retry. Correctly configured workers and unrelated jobs can proceed under the tested recovery contract.
- #258's open-job deduplication preserves the job and owed audit under both adapters. A later request after terminal completion is eligible by design.
- The independent Codex review also flagged the request-log deadline and late provider cancellation boundaries, the in-flight disabled label read before insertion, injected Ask Rx entry under the deployment kill switch, the Re-run control and history display when there is no effective enabled agent, and attribution on an unissued envelope. Source inspection found the implicated sequencing and branching. These observations have no dedicated runtime results in this run. The manual review and the separate read-only Codex CLI both covered the pinned current-main range.
- `git diff --name-only 87026260be40c646cbefa0ab0714e3fc517d3035...HEAD -- lib/agentSession.js lib/tools.js lib/schema.js agent-home/brain/ lib/rx/ lib/rxAgent.js agent-home/agents/rx-recommendation/ eval/rx/` lists `lib/agentSession.js`, `lib/rx/enablement.js`, and `lib/rxAgent.js`. Main's preserved filters therefore permit both live jobs on a future PR if the repository key is present. This run stayed local and used scripted models or replay only.

## Validation environment and commands

The checks ran from the candidate worktree with Node `24.20.0`, npm `12.1.0`, Git `2.56.1`, PostgreSQL `16.15` with TLS enabled, Chrome `159.0.8154.113`, Docker client/server `29.10.2`, Compose `v5.8.1`, and Buildx `v0.39.0`. Model-related environment variables and existing provider login files were excluded using `env -i` and a scratch home. The checkout contained only `.env.example`. PostgreSQL used the dedicated `vet-codex-six-pg` container and loopback port `56770`. Docker used the local Docker Desktop socket with the Compose and Buildx executables made available inside the scratch home.

```sh
npm ci --no-audit --no-fund
git diff --check 87026260be40c646cbefa0ab0714e3fc517d3035 HEAD
node --test test/agent-handoff-{unit,integration,e2e}.test.js test/pg-migration-order.test.js \
  test/ma15-{durable-triggers,recovery,durable-triggers-e2e}.test.js test/ma-autonomy{,-e2e}.test.js \
  test/ha09-provider-outage-{unit,integration,e2e}.test.js \
  test/ma16-switch-{paging-unit,paging-integration,paging-e2e}.test.js \
  test/ma16-switches-{unit,integration,e2e,teardown}.test.js test/ma16-ma15-integration.test.js \
  test/{storage-contract,postgres-authority,durable-state-unit,durable-state-integration,durable-state-replicas-e2e,retention-integration,ha06-migration-integration}.test.js
node --test test/model-data-governance{,-e2e}.test.js test/ma-agent-safety.test.js test/multi-agent-rx.test.js \
  test/ask-rx-route.test.js test/approval-gate-rx.test.js test/ha04-replica-chat-integration.test.js \
  test/http-disclosure.test.js test/migrate-sqlite-to-pg-{unit,integration,e2e}.test.js
env -u VET_PG_TEST_URL -u VET_PG_TEST_CONTAINER npm test
npm run test:storage-guard
bash scripts/compat-previous-release.sh 87026260be40c646cbefa0ab0714e3fc517d3035
QA_CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npm run test:browser
TMPDIR="$(getconf DARWIN_USER_TEMP_DIR)" QA_CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  node --test --test-concurrency=1 test/browser/agent-switches.browser.test.js \
  test/browser/conversation-viewer.browser.test.js test/browser/ma15-visit-drafts.browser.test.js
TMPDIR="$(getconf DARWIN_USER_TEMP_DIR)" QA_CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  node --test --test-concurrency=1 test/browser/*.browser.test.js
npm run test:docker
npm run test:archive
node scripts/audit-gate.js
env VET_EVAL_API_KEY= npm run test:eval -- --replay
env VET_EVAL_API_KEY= npm run test:eval -- --suite rx --replay
node --test /tmp/vet-codex-six-evidence/blocker-probes.mjs
node --test /tmp/vet-codex-six-evidence/rolling-probes.mjs
node --test /tmp/vet-codex-six-evidence/supersession-probes.mjs
codex review --base 87026260be40c646cbefa0ab0714e3fc517d3035 -c 'sandbox_mode="read-only"' -c 'approval_policy="never"'
```

Raw local run evidence is in `/tmp/vet-codex-six-evidence/`. The `focused.log`, `node.log`, `storage.log`, `compat.log`, `browser.log`, `docker.log`, `archive.log`, `clinical-replay.log` and `rx-replay.log` headers record the SHA and command. The test runs below identify the candidate code SHA, which is also the parent of this evidence-only commit.

| Candidate check | Passed | Failed | Skipped | Exit and evidence |
| --- | ---: | ---: | ---: | --- |
| Focused stories, SQLite and PostgreSQL | 310 | 0 | 0 | 0, `focused.log` |
| Main model-data, Rx, replica, audit and SQLite-to-Pg regressions | 107 | 0 | 0 | 0, `main-regressions.log` |
| Full Node, PG disabled | 2,122 | 1 | 99 | 1, `node.log` |
| Full PostgreSQL storage guard | 2,334 | 1 | 1 | 1, `storage.log`. The one skipped case is the opt-in busy-loop replay load profile. |
| Previous release against candidate migration | 77 | 0 | 0 | 0, `compat.log`. Previous server readiness and the one new migration policy check passed. |
| Compatibility fixture with native Darwin `TMPDIR` and write recorder | 1 | 0 | 0 | 0, `compat-storage-darwin-tmpdir.log`. The write guard accepted all 6,765 recorded operations. |
| Browser, package default concurrency | 26 | 44 | 0 | 1, `browser.log`. Many failures involved an empty DOM or expired Chromium process. |
| Changed browser cases, serial with native Darwin `TMPDIR` | 7 | 0 | 0 | 0, `browser-focused-darwin-tmpdir.log`. Covered the switch UI, blocked controls, draft history and message-chain rendering. |
| Full browser suite, Linux serial | 70 | 0 | 0 | 0, `browser-linux.log`. The container ran Node `24.24.0`, npm `11.21.3`, and Chromium `156.0.8078.159` on Debian 12 ARM64. |
| Docker | 32 | 1 | 0 | 1, `docker.log`. Only the shared-group bind-mount mode failed. Rolling deploy, cutover, provider outage and workflow lint passed. |
| Archive with local Versity Gateway `v1.12.0` | 19 | 0 | 0 | 0, `archive.log`. Fixture container and anonymous volumes were removed. |
| Clinical deterministic replay | 36 | 0 | 0 | 0, `clinical-replay.log`. Capture and safety both 100%. |
| Rx deterministic replay | 24 | 0 | 0 | 0, `rx-replay.log`. |
| Dependency audit and diff check | — | — | — | Both exit 0. No unallowlisted high or critical advisories. |
| Blocker confirmation on installed candidate | 7 | 0 | 0 | 0 across `blocker-probes.log`, `rolling-probes.log` and `supersession-probes.log`. Pass means the probe reproduced the defect. |
| Independent Codex review | — | — | — | CLI exit 0, adverse review verdict. `codex-review.log` includes the findings and the reviewer's 26 passing unit checks. |

Both full Node runs failed the unchanged `container-writable-fixture` setgid assertion. Extracting the test and helper with `git archive 87026260be40c646cbefa0ab0714e3fc517d3035 test/container-writable-fixture.test.js test/helpers/shared-group-dir.js` and running `node --test /tmp/vet-codex-six-evidence/base-group/test/container-writable-fixture.test.js` reproduced it on Darwin (3 passed and 1 failed, with `0770` observed and `02770` expected). Running `docker run --rm -v /tmp/vet-codex-six-evidence/base-group:/fixture:ro node:24-slim node --test /fixture/test/container-writable-fixture.test.js` passed 4/4 on Linux with Node `24.24.0`. The archived main checkout's `node --test --test-name-pattern 'PR26: bind-mounted' /tmp/vet-codex-six-evidence/previous-source/test/docker/docker.docker.test.js` also reproduced the Docker assertion with the same missing setgid bit (0 passed, 1 failed, 0 skipped).

The full PostgreSQL guard also reported three disposable previous-release `data` directories. With no `TMPDIR`, BSD `mktemp -d` used the per-user Darwin temporary directory while the Node guard allowed `/tmp`. An explicit `/private/tmp` still left the BSD temp location elsewhere. Setting `TMPDIR="$(getconf DARWIN_USER_TEMP_DIR)"` brought the recorder and child commands into agreement. The isolated recheck used `VET_FS_RECORD=/tmp/vet-codex-six-evidence/compat-darwin-writes.ndjson node --import ./test/helpers/fsWriteRecorder.js --test test/ha06-previous-release-e2e.test.js`, followed by `node scripts/check-storage-writes.js /tmp/vet-codex-six-evidence/compat-darwin-writes.ndjson`. No guard allowlist was changed.

The second full Darwin browser attempt was stopped when intermittent empty DOM results recurred and the isolated Linux run was ready. The runner reported 5 passes, 6 failures, 23 cancellations, and 0 skips before it exited. The completed Linux run used the byte-for-byte tracked tree exported from the candidate SHA. Package installation completed before network disconnect. The Chromium launcher used `--no-sandbox` and `--disable-dev-shm-usage` inside the disposable container.

```sh
docker run --rm -d --name vet-codex-six-browser-linux node:24-slim tail -f /dev/null
docker exec vet-codex-six-browser-linux mkdir -p /candidate
git archive 995896e2cad641134b263c9e0e2dcca3c3d5d401 | \
  docker exec -i vet-codex-six-browser-linux tar -x -C /candidate
docker exec -w /candidate vet-codex-six-browser-linux bash -c \
  'set -e; apt-get -o Acquire::Retries=1 -o Acquire::http::Timeout=20 update; apt-get install -y --no-install-recommends chromium ca-certificates fonts-liberation; npm ci --no-audit --no-fund; node -v; npm -v; chromium --version'
docker network disconnect bridge vet-codex-six-browser-linux
docker exec -w /candidate vet-codex-six-browser-linux sh -c \
  'printf "%s\n" "#!/bin/sh" "exec /usr/bin/chromium --no-sandbox --disable-dev-shm-usage \"\$@\"" > /tmp/vet-qa-chromium && chmod +x /tmp/vet-qa-chromium && QA_CHROME=/tmp/vet-qa-chromium node --test --test-concurrency=1 test/browser/*.browser.test.js'
```

The tested SHA is a local integration checkpoint. Mixed-version rollout safety and durable proposal publication and supersession remain open review gates, along with the separately tracked claim scan defect. The test results above record the successful story scenarios and the remaining failures without changing issue or publication state.
