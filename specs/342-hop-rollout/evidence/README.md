# #342 verification evidence

## Revisions

| Role | Revision |
| --- | --- |
| Plan ancestry | `a0219e537af959d9d4b8be30bc8cf96654fa99a0` |
| Reproduction candidate | `995896e2cad641134b263c9e0e2dcca3c3d5d401` |
| Pinned main legacy reader | `87026260be40c646cbefa0ab0714e3fc517d3035` |
| Last successful staging deployment source | `08ca72e3388fd606c8bd02f3ac3e059b96d646b4` |
| Tests-only red | `32fbefcf660f4eeac58bd2f84ba1845702371ee9` |
| First green | `7f19f367da66c19d86ec84027a52e2ba6b8a5cb3` |
| Additional importer red test | `a6bd0f524430b9b088526f326df038645451519e` |
| Activation command introduced | `8fbf26a07a03f5577d96d295183b1d5e7b81e3f5` |
| Managed credential admission | `7d8508dc97cabfcf56a404a0a03125ce1f01cb8b` |
| Immutable bridge | `b8c7fe1d69d6a618179dce0552ff41f645fda382` |
| Final tested activation revision | `4ad06d6af691e439556fb37fe8e2b1b78d682fcf` |

Node.js 24.20.0, npm 12.1.0, pg 8.23.1, PostgreSQL 16.15 (Debian
16.15-1.pgdg13+2), Docker Engine 29.10.2, Git 2.56.1 and Specify CLI 1.0.13.
`npm ci --no-audit --no-fund` installed the dependency tree. The isolated
PostgreSQL services were local Docker containers. All source data, OIDC
identities, credentials, signing keys and model outputs were synthetic.
The mixed-version logs identify each checkout and PID. Each PostgreSQL
case creates a dedicated database with independent login identities, and
both readers share each case's authority.

## Focused red, green and refactor

```sh
VET_342_APP_REF=995896e2cad641134b263c9e0e2dcca3c3d5d401 node --test test/remediation-342-{unit,integration,e2e}.test.js
node --test test/remediation-342-{unit,integration,e2e}.test.js
node --test --test-name-pattern='importing existing SQLite hops' test/remediation-342-integration.test.js
node --test test/remediation-342-{unit,integration,e2e}.test.js
VET_342_LEGACY_REF=08ca72e3388fd606c8bd02f3ac3e059b96d646b4 node --test test/remediation-342-{unit,integration,e2e}.test.js
```

| Run | Exit | Unit | PostgreSQL integration | PostgreSQL E2E | Skips |
| --- | --- | --- | --- | --- | --- |
| [Red](red.log) | 1 | 1 passed, 1 failed | 2 failed | 1 failed | 0 |
| [First green](green.log) | 0 | 2 passed | 2 passed | 1 passed | 0 |
| [Importer red](import-red.log) | 1 | Filtered | 1 failed | Filtered | 0 |
| [Importer green](import-green.log) | 0 | Filtered | 1 passed | Filtered | 0 |
| [Refactor and final](refactor.log) | 0 | 2 passed | 3 passed | 1 passed | 0 |
| [Staging-ref rerun](staging-mixed.log) | 0 | 2 passed | 3 passed | 1 passed | 0 |

Red reproduced the storage defect in each real PostgreSQL case. The candidate
wrote depth 1 at sequence 2, reported an intact chain of two rows, and the
legacy reader reported `brokenAt: 2` with a content hash mismatch. The
unit control checks the original legacy hash. The importer red run
copied the hop and its hash before activation.

On the final revision, both reader orders verified a four-row chain and its
signed archive. The pre-activation ledger and replay matched, including the
released 007/009 prefix and unchanged 010. The fresh and upgraded checksum
lists matched while activation advanced the upgraded 011 row from 1.0.0
to 1.1.0. The E2E test exercised an already-open legacy app and archive,
legacy reconnection, legacy rollback readiness before activation and
bridge rollback readiness afterward.

## Previous releases

```sh
export VET_COMPAT_REUSE_NODE_MODULES=1
export VET_COMPAT_PREVIOUS_REF=87026260be40c646cbefa0ab0714e3fc517d3035
bash scripts/compat-previous-release.sh "$VET_COMPAT_PREVIOUS_REF"
export VET_COMPAT_PREVIOUS_REF=08ca72e3388fd606c8bd02f3ac3e059b96d646b4
bash scripts/compat-previous-release.sh "$VET_COMPAT_PREVIOUS_REF"
```

Each run exited 0 with 77 passed and no failures, cancellations or skips.
Both checked two new migration files, previous-image PostgreSQL HTTP readiness
and previous-image storage writes using the same dependency tree.
[Pinned-main compatibility](compatibility.log)
[Recorded staging compatibility](staging-compatibility.log)

GitHub records a successful staging deployment for the staging SHA. Its
production deployment query returned no records, and the live image digest
and login inventory remain release-time verification items.
[Staging status](https://api.github.com/repos/jbaker7989/VetManagementService/deployments/8909271280/statuses)

## Regressions and broader verification

```sh
node --test test/durable-state*.test.js test/agent-handoff-*.test.js test/ma15-*.test.js test/ma16-*.test.js test/ha06-*.test.js test/pg-migration-order.test.js test/archive-reader-*.test.js test/snapshots-archive-db-*.test.js
node --test test/migrate-sqlite-to-pg-*.test.js test/pg-connection-loss-*.test.js test/pg-configured-metrics-integration.test.js test/ha05-rolling-deploy-*.test.js
node --test --test-concurrency=1 test/agent-handoff-e2e.test.js test/ha06-previous-release-e2e.test.js test/ma15-durable-triggers-e2e.test.js
node --test --test-name-pattern='duplicate Re-run clicks during a backoff' test/ma15-durable-triggers-e2e.test.js
node --test --test-concurrency=1 test/ha03-scheduled-work-e2e.test.js test/storage-guard-e2e.test.js
node --test test/ha04-replica-chat-e2e.test.js
npm run test:storage-guard
```

The planned regression command passed 217/217 after activation coverage was
enabled in the single-version PostgreSQL fixtures. A later parallel run
on the final code passed 214/217 with no skips. The #56 HTTP reset and the
HA-06 previous-image startup failure passed on the isolated rerun. The
existing SQLite #258 Re-run assertion also reproduced on the untouched plan
baseline in run 8 of 8, with two successful responses naming different
jobs. The last planned regression rerun exited 1 with 216 passes and the
same #258 failure, with no skips. [Baseline Re-run reproduction](baseline-rerun-race.log)

The SQLite import, PostgreSQL connection and configured metrics, and
managed rollout regression command passed 43/43 with no skips. With the CI
TLS configuration applied, the isolated scheduled snapshot and storage guard
E2E cases passed 7/7 with no skips. [Regression excerpts](regressions.log)

The broad suite includes all six #342 tests via the normal test glob and
filesystem recorder. The first broad run passed all #342 tests and the
filesystem write check. It had 2,334 passes, 6 reported failures and 1
opt-in skip overall. That run used PostgreSQL without the CI TLS settings.
The rerun with the CI TLS settings exited 1 with 2,339 passes, 2 failures
and 1 opt-in skip. All six #342 tests passed. The filesystem write check
passed for 117,706 recorded operations. The remaining failures were the
baseline #258 Re-run race and an HA-04 nginx fixture that could not find
a session routed to replica A. HA-04 passed its isolated rerun. The broader
publication gate remains open.

## Local implementation history

```text
32fbefc test: reproduce legacy agent-hop verifier rejection (#342)
cf0cc0f fix: stage the agent-hop reader bridge (#342)
8fbf26a fix: activate hop writes after PostgreSQL reader exclusion (#342)
7f19f36 test: verify activation and the activated storage contracts (#342)
a6bd0f5 test: cover hop import, signed archive and worker activation (#342)
8b783b9 fix: close the hop import path in the reader bridge (#342)
7d8508d fix: admit only hop-capable images on bridge credentials (#342)
1c25173 test: identify all pinned readers in rollout evidence (#342)
b8c7fe1 fix: preserve application identities during the hop bridge (#342)
4ad06d6 test: pin the final hop bridge revision (#342)
```
