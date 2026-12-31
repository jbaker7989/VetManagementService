# #340 clock fixture regression

The integrated tip `452267fd4e5f215afbf53f709e36ab46cf4a8d6f` failed the existing claim and transition clock test with `Durable state listing did not advance its cursor`. The fake returned a row without `seq`. The SQLite and PostgreSQL `listState` implementations return numeric `seq` values in ascending order for rows after the supplied `afterSeq`. The shared iterator validates each sequence before offering the row to the claim decision.

The corrected fixture serves one ordered row per page. The test sees cursor `0` on the first read and cursor `2` on the second, finds the eligible row at sequence `5`, and checks that both listing calls and all decisions received database time `7777`. The fixture commit is `36d4f0fcb983536b54f2a85313157601757a019d`, whose direct parent is the integrated tip. The real adapter runs confirm the durable sequence contract.

## Runtime and commands

Darwin arm64, Node `24.20.0`, npm `12.1.0`, `node:sqlite` `3.53.4`, and `pg` `8.23.1`. PostgreSQL `16.15` (Debian `16.15-1.pgdg13+2`, arm64) ran in a disposable `postgres:16` container on Docker `29.10.2` with TLS enabled. For the reruns, `VET_PG_TEST_URL` pointed to the service on `127.0.0.1:51335` and `VET_PG_TEST_CONTAINER` was `vet-remediation-340-fixture-pg`.

| Suite | Exact command |
| --- | --- |
| HA-02 clock unit | `node --test test/ha02-db-clock-unit.test.js` |
| #340 focused | `node --test test/remediation-340-unit.test.js test/remediation-340-integration.test.js test/remediation-340-e2e.test.js` |
| #261 paging | `node --test test/ma16-switch-paging-e2e.test.js test/ma16-switch-paging-integration.test.js test/ma16-switch-paging-unit.test.js` |
| Clock and workflow | `node --test test/storage-contract/clock-skew.test.js test/cycle2-lease.test.js test/agent-workflow-e2e.test.js test/agent-workflow-integration.test.js test/agent-workflow-unit.test.js test/ha09-provider-outage-e2e.test.js test/ha09-provider-outage-integration.test.js test/ha09-provider-outage-unit.test.js` |

## Results

| Run | Tested revision | Pass | Fail | Cancelled | Skipped | Exit |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| HA-02 clock unit, red | `452267f` | 5 | 1 | 0 | 0 | 1 |
| HA-02 clock unit, green | `452267f` with the fixture edit committed as `36d4f0f` | 6 | 0 | 0 | 0 | 0 |
| HA-02 clock unit, clean rerun | `36d4f0f` | 6 | 0 | 0 | 0 | 0 |
| #340 focused | `36d4f0f` | 16 | 0 | 0 | 0 | 0 |
| #261 paging | `36d4f0f` | 20 | 0 | 0 | 0 | 0 |
| Clock and workflow | `36d4f0f` | 50 | 0 | 0 | 0 | 0 |

The #340 focused run included nine unit tests, three SQLite integration tests, three PostgreSQL integration tests, and one SQLite E2E. The #261 run included three unit tests, eight SQLite integration tests, eight PostgreSQL integration tests, and one SQLite E2E.
