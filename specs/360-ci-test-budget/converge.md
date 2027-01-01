# Verification for #360

## Hosted timing evidence

| Test job | Setup through TLS | Storage guard | Compatibility | Job result |
| --- | ---: | ---: | ---: | --- |
| [PR #357, head 2b36123](https://github.com/jbaker7989/VetManagementService/actions/runs/53161666358/job/164623396935) | 28s | 14m02s | 35s before cancellation | Cancelled at 15m08s |
| [PR #359](https://github.com/jbaker7989/VetManagementService/actions/runs/53145422988/job/164578267508) | 28s | 9m47s | 25s | Passed in 10m44s |

The job budget is 30 minutes. The guard has a 22-minute command deadline, compatibility has its existing 240-second deadline, and each has a 15-second termination grace. The job retains 3m30s for setup and teardown even if both commands reach their hard limits. The observed setup took about half a minute.

```sh
gh api repos/jbaker7989/VetManagementService/actions/runs/53161666358/jobs
gh run view 53161666358 --job 164623396935 --log
gh api repos/jbaker7989/VetManagementService/actions/runs/53145422988/jobs
```

## Regression tests

```sh
node --test --test-name-pattern='#360' test/workflows.test.js
node --test test/workflows.test.js
actionlint .github/workflows/ci.yml
docker run --rm --mount "type=bind,source=$PWD,target=/work,readonly" -w /work \
  node:24-slim node --test --test-name-pattern='#360|deploy target script validates its tag' test/workflows.test.js
```

The first command failed all three new tests against the original workflow. It found the 15-minute job cap, the old step configuration, and the missing deadline on the storage guard command. With the fix, the workflow test file passed all 21 tests and `actionlint` passed. The Linux run passed the three #360 checks and the existing deploy target assertion that requires Bash 4 or newer, with zero skips.

## PostgreSQL sequence

```sh
docker run --rm -d --name vet-ci-360-pg -e POSTGRES_PASSWORD=postgres-test-only \
  -p 127.0.0.1::5432 --health-cmd='pg_isready -U postgres' \
  --health-interval=5s --health-timeout=5s --health-retries=10 postgres:16
docker inspect vet-ci-360-pg --format '{{.State.Health.Status}}'
docker exec vet-ci-360-pg psql -U postgres -v ON_ERROR_STOP=1 \
  -c "ALTER SYSTEM SET ssl_cert_file = '/etc/ssl/certs/ssl-cert-snakeoil.pem'" \
  -c "ALTER SYSTEM SET ssl_key_file = '/etc/ssl/private/ssl-cert-snakeoil.key'" \
  -c "ALTER SYSTEM SET ssl = 'on'" -c 'SELECT pg_reload_conf()'
docker exec vet-ci-360-pg psql -U postgres -Atc 'SHOW server_version; SHOW ssl;'

export VET_PG_TEST_CONTAINER=vet-ci-360-pg
export VET_PG_TEST_URL=postgres://postgres:postgres-test-only@$(docker port "$VET_PG_TEST_CONTAINER" 5432/tcp)/postgres
export GITHUB_EVENT_NAME=pull_request CI=true
/usr/bin/time -p npm ci
/usr/bin/time -p timeout --verbose --kill-after=15s 22m npm run test:storage-guard
/usr/bin/time -p timeout --verbose --kill-after=15s 240 bash scripts/compat-previous-release.sh
```

The fixture reported PostgreSQL 16.15 and `ssl=on`. On the first attempt, `npm ci` took 3.81s. The storage guard ran 2,439 tests in 270.24s including the filesystem check. It reported 2,437 passed, one failed, and one opt-in skip. The filesystem check passed on 246,782 records. The existing HA-03 PostgreSQL end-to-end test failed at `surviving replicas stay ready`. The step exited 1 before its command deadline. [#242 tracks timing failures in the same test](https://github.com/jbaker7989/VetManagementService/issues/242).

The separate compatibility command completed in 23.91s. It passed migration policy and PostgreSQL HTTP readiness, then reported 81 passed, zero failed, and zero skipped.

On a new PostgreSQL 16.15 fixture named `vet-ci-360-pg-retry` with the same TLS setup, the isolated HA-03 test passed in 16.47s with zero skips. The same fixture was used for the second full run with `HA03_DEBUG=1` to capture replica logs.

```sh
HA03_DEBUG=1 node --test test/ha03-scheduled-work-e2e.test.js
```

The second full run completed all three commands successfully in 291s. The elapsed times exclude container initialization and TLS setup.

| Command | Elapsed | Result |
| --- | ---: | --- |
| `npm ci` | 3.38s | Exit 0 |
| `timeout --verbose --kill-after=15s 22m npm run test:storage-guard` | 264.03s | 2,438 passed, zero failed, zero required skips, one opt-in #251 load test skipped. Filesystem check passed on 246,760 records. |
| `timeout --verbose --kill-after=15s 240 bash scripts/compat-previous-release.sh` | 23.84s | 81 passed, zero failed, zero skipped. Migration policy and PostgreSQL HTTP readiness passed. |

## Hosted acceptance

Record the fix PR’s final CI job and the fresh PR #357 job independently. PR #357 requires a head that contains the workflow fix from main. The old cancellation remains the regression evidence.
