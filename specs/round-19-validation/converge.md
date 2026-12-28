# Round 19 independent validation

Validator: Claude. Branch `r19/integration`, based on `r19/plan` (`1c990b0`). The verified code head is `fe1ade0`; this report is committed on top of it. Every suite below ran on `fe1ade0` unless a row says otherwise. Synthetic data only, no API keys and no paid model calls. Nothing was pushed.

**Verdicts:** #252 accept · #144 accept, with F1 and F2 settled here · #192 accept · #181 accept. Before merging, note the release condition in R1.

## Merge record

| Order | Branch | Tip | Merge commit | Conflicts |
| ---: | --- | --- | --- | --- |
| 1 | `r19/252-hidden-error-logs` | `c31642e` | `eb5eb96` | None |
| 2 | `r19/144-storage-completeness-guard` | `ce8ac8a` | `67fab17` | None |
| 3 | `r19/192-credential-lifecycle` | `8181211` | `a683497` | `test/helpers/oidc-provider.js`: #144 added a `tls` option and #192 added a `clientSecret` option to the same `startOidcProvider` signature. Kept both (`{ …, tls, clientSecret }`). The bodies merged cleanly. |
| 4 | `r19/181-rolling-deploys` | `909dd99` | `c5224b3` | `lib/shutdown.js`: in the final snapshot's `catch`, kept #181's `clearTimeout(deadline)` and #252's `logHiddenError(…)`, so no `err.message` is logged. `server.js` `start()`: kept #181's `createApp({ …, isDraining: drain.isDraining, trackRequest: drain.track, … })` and #252's `logHiddenError` for "reference data: not ready". |

`package.json`, `lib/metrics.js` and `.github/workflows/ci.yml` merged without conflicts. Validation commits on top of the merges:

| Commit | Content |
| --- | --- |
| `7d5d427` | Red tests for F1 and F2 (`test/agent-settings.test.js`, `test/storage-guard-exceptions.test.js`), with `evidence/f1-red.log` and `evidence/f2-red.log`. |
| `27f20b6` | Settles F1, F2 and the cross-story inventory miss I1 (see Findings). |
| `fe1ade0` | The DEP-02 test child no longer locks `agent-home/settings.json` (the rest of F1). The red guard run is in `evidence/f1-dep02-red.log`. |

## Commands and counts

All runs were on macOS (Darwin 27.2) with Node v24.20.0 and npm 12.1.0. PostgreSQL was a throwaway `postgres:16` (16.15) on a random `127.0.0.1` port. Its password came from `openssl rand -hex 16`, was kept in a mode-600 scratch file outside the repository, and was never committed. TLS was enabled with the same `ALTER SYSTEM` steps as CI. The container was removed afterwards. The load averages before the quiet runs were 3.5 to 8. Summary lines are in [evidence/gates.log](evidence/gates.log).

| # | Command | SHA | Pass | Fail | Skip | Result |
| ---: | --- | --- | ---: | ---: | ---: | --- |
| 1 | `npm ci` | `c5224b3` | — | — | — | OK, 0 vulnerabilities |
| 2 | `npm test` (no PostgreSQL), before fixes | `c5224b3` | 1817 | 3 | 52 | **Red**, as expected: F1 (`settings.json.lock`) and I1 (unreviewed `localTurns` Set) |
| 3 | `npm test` (no PostgreSQL) | `fe1ade0`¹ | 1825 | 0 | 52 | Pass (1877 tests, 110.7 s) |
| 4 | `VET_PG_TEST_URL=… npm test`, quiet | `fe1ade0`¹ | 1978 | 0 | 0 | Pass (123.6 s) |
| 5 | `VET_PG_TEST_URL=… npm test`, with 8 busy loops | `fe1ade0`¹ | 1978 | 0 | 0 | Pass (134.7 s, load average about 25) |
| 6 | `VET_PG_TEST_URL=… npm run test:storage-guard`, before the dep02 fix | `27f20b6` | 1978 | 0 | 0 | **Red**: one unexpected write, `agent-home/settings.json.lock`, from the DEP-02 test child |
| 7 | `VET_PG_TEST_URL=… npm run test:storage-guard` (the CI configuration) | `fe1ade0` | 1978 | 0 | 0 | Pass: "Storage write check passed (37903 records)" |
| 8 | `npm run test:storage-guard` (no PostgreSQL) | `fe1ade0` | 1825 | 0 | 52 | Pass: "Storage write check passed (35271 records)" |
| 9 | `VET_EVAL_API_KEY='' npm run test:eval -- --replay` | `fe1ade0` | 36 | 0 | 0 | PASS: capture 100%, safety 100% |
| 10 | `VET_EVAL_API_KEY='' npm run test:eval -- --suite rx --replay` | `fe1ade0` | 24 | 0 | 0 | PASS: every Rx count is at 100% |
| 11 | `QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser` | `fe1ade0` | 64 | 0 | 0 | Pass |
| 12 | `npm run test:docker` | `fe1ade0` | 30 | 0 | 0 | Pass (160 s), including `HA-05 AC1–AC3` and actionlint |
| 13 | `VET_PG_TEST_URL=… npm run test:archive` | `fe1ade0` | 19 | 0 | 0 | Pass, including `#192 A1` and `A2` on PostgreSQL |
| 14 | `node scripts/audit-gate.js` | `fe1ade0` | — | — | — | PASS: no unallowlisted high or critical advisories |
| 15 | `git diff --check r19/plan...HEAD` | report commit | — | — | — | Clean. A first run flagged trailing whitespace in this branch's own `f1-red.log`, which was stripped. |
| 16 | `actionlint` (1.7.12) | `fe1ade0` | — | — | — | Clean |

¹ Rows 3 to 5 ran on `27f20b6`. The only change in `fe1ade0` is to `test/dep02-unwired-skills.test.js`. Rows 7 and 8 rerun that whole suite on `fe1ade0`.

**Load-related timing failures the developers reported.** None of the three reproduced in five full runs (rows 3, 4, 5, 7 and 8, including the loaded run):

- The C2L delivery-lease fixture (`test/cycle2-lease.test.js`, 6 tests) passed every time.
- The deterministic replay e2e ("29 end-to-end: CLI replays every golden case") took 52 to 69 s against its 170 s limit.
- No lease-timing test failed.

Nothing was rerun as a flake.

## Behaviour digests

| Ref | `clinicalBehaviorDigest()` | `rxBehaviorDigest()` |
| --- | --- | --- |
| `main` `8988a41` (and `r19/plan`) | `d6df48aa70535b9bf61328667af1e14e59727645d4f984fc25ccb1c50b0c65cd` | `6554f3bb9584a53af8fa65e272433ed5ae7eac4a05066243d7261d3dcf5bfb1b` |
| `r19/integration` `fe1ade0` | `de58dd649d457324f2c3511ccf1bc6ce6011b39e68b41039ff68ef3ff9183309` | `d647f34b4304670488684e7c0d3956ea098f71539adb4fcf669e56e9a2cbe3df` |

Both digests move, and only #252 moves them. Each branch tip was measured separately: #144, #192 and #181 leave both digests at `main`'s values, and #252's tip already has the integrated values. #252 changes the diagnostics in `lib/tools.js`, an input to both digests, and in `lib/rxAgent.js`, an input to the Rx digest. The validation fixes touch `lib/agentSession.js` and `lib/agents/specialistSession.js`, which are not digest inputs, and the integrated digests equal #252's. See R1.

## Mutation results

Each production change was reverted locally, never committed, and restored with `git checkout`. Logs are summarised in `evidence/gates.log`.

| Story | Mutation | Tests run | Result |
| --- | --- | --- | --- |
| #252 | `logHiddenError` appends `: ${err?.message}` to the log line | `hidden-error-{unit,integration,e2e}` | **Red: 6 of 6 fail** (2 unit, 2 integration, 2 e2e) |
| #192 | Expiry check removed (`const expired = false`) | `credential-lifecycle-{unit,integration,e2e}`, with PostgreSQL | **Red: 3 of 10 fail**, covering U1 (unit), I1 (integration) and E1 (e2e) |
| #192 | Keyring lookup by `keyId` replaced with "the newest key in the ring" | `credential-lifecycle-unit`, then `npm run test:archive` | **Red**: U2 (unit) fails, and the archive suite fails A1 (PostgreSQL rotation through verify, reconcile and restore) |
| #181 | `drain?.begin()` removed, so readiness doesn't flip before the drain | `ha05-rolling-deploy-{unit,integration}`, with PostgreSQL | **Red: 2 of 5 fail**, covering the unit drain test and the two-replica PostgreSQL integration test |
| #144 | `server.js` `start()` writes `<repo>/.r19-mutation-planted` | `storage-guard-e2e` | **Red** in SQLite and PostgreSQL mode, naming the planted path |
| #144 | In PostgreSQL mode, `server.js` writes `$VET_DATA_DIR/planted-clinical.json` | `storage-guard-e2e` | **Red in PostgreSQL mode only**, naming the file. This is correct, because SQLite keeps its authority there. |

The F1 fix was also mutated: pointing `agentSettingsManager` back to `SettingsManager.create` turns both F1 tests red.

## Edge-case probes

- **#252.** A probe drove `publicMessage`/`logHiddenError` through 14 cases, with synthetic names, `postgres://u:pw@…` and `http://10.x` URLs embedded in each. The cases were:
  - a `cause` chain, two levels deep, with an object cause;
  - an `AggregateError` with an inner `EIO`;
  - a string throw, objects with `message`, `code` or `stack`, a null-prototype object, `undefined`, `null` and a number;
  - a `pg` error and a `DatabaseError` with `detail`, `where` and `hint` and code `23505`;
  - an error whose `code` or `name` is clinical text;
  - a non-UUID correlation ID.

  There were **0 leaks**. Lines carry only the operation, reason, class from a closed list, code from a closed list and a UUID correlation ID. A sweep of the merged tree for log calls that interpolate `err.message`, `.stack`, `.detail` or `.cause` found only `expose`-gated startup messages.
- **#192.**
  - Expiry exactly at `exp` is refused (`now >= exp * 1000`; unit U1). There is no skew grace, which the runbook states.
  - A client ID may have at most two records, so a third is refused, and digests must be unique.
  - Exp values are whole Unix seconds up to the year 9999, so a value given in milliseconds is refused.
  - An empty keyring (`verifyKeyFiles: {}`) is refused by the config schema.
  - A `keyId` with `/` is refused by `SIGNING_KEY_ID`. Key IDs are only map keys, and key files come from operator configuration, so a key ID never becomes a path.
  - A manifest signature without a `keyId` fails closed with `signature_key_missing`, even in a legacy single-`publicKeyFile` deployment. Every signer since #18 has emitted a `keyId`, so only a synthetic manifest reaches this; see N3.
  - Denials record `credential_expired` or `credential`, never the token. The metric labels are configuration slot numbers.
- **#181.**
  - **SIGTERM during a streaming turn.** The stream has `VET_DRAIN_MS` to finish. After that the connections are closed and the turn lease is released, and the runbook says so.
  - **A POST during a drain.** It gets `503 REPLICA_DRAINING` with `Connection: close`. nginx's `proxy_next_upstream` has no `non_idempotent`, so the POST is not resubmitted.
  - **A replica that never becomes ready.** The rollout stops that replica and halts, leaving its peer serving (Docker e2e).
  - **Both replicas draining at once.** `drain` refuses to remove the last ready member. Two concurrent operator commands could race this check; see N2.
  - **`takeTurn` while `closingTurns` is set.** It returns `null` without a response, but `releaseLocalTurns` runs only inside the snapshot, after `server.close()` has resolved, so no client is waiting.
- **#144.** Under the recorder, a probe wrote through each of these:
  - `createWriteStream` and FileHandle `write`;
  - `fs.cp`, `fs.cpSync` and `fs.promises.cp`, all recursive;
  - a URL path, a raw fd and a symlinked directory (recorded with its realpath);
  - a Node child with an inherited environment, and one with an empty environment.

  All of them were recorded. A write by a **non-Node** child (`/bin/sh -c 'echo > file'`) is not recorded; see N1. A file-system sweep after every suite in this report found no stray repository file.

## Findings

| ID | Severity | Story | Evidence | Fixed here or to file |
| --- | --- | --- | --- | --- |
| F1 | Important | #144 | Each clinic chat and intake session, each specialist session and the DEP-02 test child built Pi's `FileSettingsStorage`. That storage takes a `proper-lockfile` lock (`agent-home/settings.json.lock`) on every **read**. Rows 2 and 6 show this, as do `evidence/f1-red.log` and `evidence/f1-dep02-red.log`. | **Fixed here (test-first).** The new `lib/agentSettings.js` reads the reviewed `settings.json` once and returns Pi's supported `SettingsManager.inMemory(...)`. It is passed to the loader and session in `lib/agentSession.js` and `lib/agents/specialistSession.js`. The DEP-02 child passes the shipped settings in memory, so its default skill discovery is unchanged. Tests are in `test/agent-settings.test.js`: a unit test showing the same settings as Pi's file manager with no lock or rewrite, a source check of both session builders, and a real Pi loader and session run under the recorder. The `storage-guard-e2e` and full-suite guard tests now pass. No allowlist entry was needed. Neither file is a digest input. |
| F1b | Important | #144 (Rx) | `lib/rxAgent.js` (Ask Rx consults) and `lib/eval/rxSession.js` (live Rx eval) still build Pi's default settings manager, so each Rx consult in service writes `agent-home/settings.json.lock`. The suite doesn't exercise these with a real Pi session, so the guard is green. The fix wasn't made here because `lib/rxAgent.js` is an Rx digest input: editing it would invalidate Rx reports a second time and needs a live Rx eval. | **To file.** *"Rx agent sessions lock agent-home/settings.json (follow-up to #144 F1)"*. **AC1:** `lib/rxAgent.js` and `lib/eval/rxSession.js` pass `agentSettingsManager(AGENT_HOME)` to `DefaultResourceLoader` and `createAgentSession`. **AC2:** a recorder test runs the default Rx session factory and sees no write beside `agent-home/settings.json`. **AC3:** the Rx digest change is recorded, and it ships in the same release as the next live Rx report. |
| F2 | Important | #144 / #206 | PostgreSQL mode writes `VET_DATA_DIR/backups/changes.jsonl` through the compatibility projection in `lib/store.js`. The guard e2e on PostgreSQL reported `clinic/backups` and `clinic/backups/changes.jsonl`, with `backups` left behind. | **Settled here with a scoped exception; removal is #206.** `POSTGRES_DATA_DIR_EXCEPTIONS` in `scripts/check-storage-writes.js` has three entries, each tagged `issue: "#206"` and matched exactly by relative path and operation: `backups` for mkdir, `backups/changes.jsonl` for appends and rotation, and `backups/changes.1.jsonl` for rotation. `unexpectedPostgresDataFiles` tolerates only those leftovers. The new `test/storage-guard-exceptions.test.js` shows that the guard still refuses everything else: unlink or symlink of the projection, `changes.2.jsonl`, `backups/snapshot.json`, `backups/snapshots/`, `patients.json`, `changes.jsonl` at the data root, a symlinked alias, and the same path in the repository in either mode. The planted-write mutation still goes red. Delete the entries with #206. |
| I1 | Important | #181 × #144 | After merging, `test/storage-completeness.test.js` failed on #181's new `server.js:createApp:localTurns:Set` (row 2). | **Fixed here.** Added a reviewed inventory entry: the Set holds this process's turn-lease handles, released during the drain. The leases themselves are database rows (HA-04). |
| R1 | Important (release condition, not a defect) | #252 | Both behaviour digests change (see Behaviour digests). Ask Rx enablement and per-model clinical and Rx eligibility are bound to these digests. In production, after deploying this round, chat and intake are unavailable for any model without a live clinical report at `de58dd64…`, and Ask Rx reports "agent behavior changed" until a live Rx report at `d647f34b…` is recorded and the Rx switch is re-approved. | **Owner action at merge:** record one live clinical report and one live Rx report at the integrated digests before deploying to a clinic, as in rounds 14 and 15. These are paid model calls. Add this to the Results and release note. |
| H1 | Important (input to HA-06 #182) | #181 | `docs/devops/production-runbook.md:623` says only "Schedule a separate database cutover for releases with a changed migration history". The rollout correctly refuses such an image in preflight (Docker e2e). There is no documented procedure, ordering, downtime window or rollback for that cutover. | **To file under #182, not implemented here.** *"HA-06: Database cutover procedure for releases that change the migration history"*. **AC1:** the runbook gives the stop, migrate, start order for a changed history, its expected downtime, and how to verify `/readyz`. **AC2:** it covers rollback when the old image can't serve the new history (restore point or forward fix). **AC3:** a Docker test runs the procedure and shows the old replicas refused and the new ones ready. |
| N1 | Nit | #144 | The recorder sees only Node `fs` calls. A non-Node child (`sh`, `openssl`, `docker cp`) that writes into the repository goes unrecorded. There is no current offender: a post-run sweep found no stray repository files. | **To file.** *"Storage guard: detect non-Node writes into the repository"*. **AC1:** `test:storage-guard` also fails on repository files created or modified during the run that are outside the allowlist, found by an mtime sweep that excludes `.git` and `node_modules`. **AC2:** a test plants a write from `/bin/sh` and the guard fails. |
| N2 | Nit | #181 | `rolling-deploy.js drain` checks for a ready peer before draining. Two drains run at the same moment by different operators could both pass the check and drain the whole pool. | **To file (low).** *"Rolling deploy: serialise operator commands"*. **AC1:** concurrent `drain`, `roll`, `add` or `rollback` invocations against one project are refused, with a clear message, by a lock taken in the proxy or the database. |
| N3 | Nit | #192 | A signature without a `keyId` now fails as `signature_key_missing`, even with the legacy single `publicKeyFile`. Before #192 the keyId was ignored. Every signer since #18 has written a `keyId`, so only a synthetic manifest reaches this. | **To file only if pre-#18 manifests exist anywhere.** Otherwise, document the closed failure in `docs/security/credential-rotation.md`. |
| N4 | Nit | Pre-existing | `agent-home/settings.json` sets `"thinkingLevel": "low"`, but Pi reads `defaultThinkingLevel`. `getDefaultThinkingLevel()` returns `undefined` with both the file manager and the in-memory manager. Behaviour is unchanged by this round. | **To file (low).** *"agent-home/settings.json thinkingLevel key is ignored by Pi"*. Rename the key to `defaultThinkingLevel`, or remove it. Renaming changes both digests, so do it with the next live reports. |

## Acceptance criteria review

- **#252.** AC1, AC2 and AC3 are each met and tested at unit, integration and end-to-end level. The developer's mapping in `specs/252-hidden-error-logs/converge.md` holds on the integrated head, and the mutation turns every level red. The developer's open "clean full PostgreSQL run" item is closed by rows 4 and 5.
- **#144.**
  - AC1 is met. The full suite and the scripted HTTP session run under the recorder, with the allowlist in one exported constant, and the guard runs in the CI `test` job. Only the #206 exception remains, scoped and named.
  - AC2 is met. The inventory scanner has a reviewed list, and the reopen test covers every store named in Scope on SQLite and PostgreSQL.
  - Both ACs are tested at all three levels.
- **#192.**
  - AC1 is met: `docs/security/credential-rotation.md` has a section for each of the five credentials, and the rotation tests pass on PostgreSQL, OIDC and a stub provider.
  - AC2 is met: tests A1, A2 and U2 cover it, and the keyring mutation turns them red.
  - AC3 is met: tests U1, U3, U4, I1 and E1 cover it, and the alert rule is at 14 days.
  - Each AC is tested at all three levels.
- **#181.** AC1, AC2 and AC3 are met and tested at all three levels, including the 30-test Docker suite. The migration-history cutover is documented only as a requirement; see H1.
