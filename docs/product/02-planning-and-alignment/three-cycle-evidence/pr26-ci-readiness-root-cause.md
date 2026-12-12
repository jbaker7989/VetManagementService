# PR #26 CI Docker failure: root cause and test report

- PR: https://github.com/jbaker7989/VetManagementService/pull/26 (run 49009488686, docker job 150744910805)
- Base reproduced: `0fdf87040afee050e30edc7eaa512204ffef8e25`
- Failing test: `test/docker/docker.docker.test.js`, "SEC-002: readiness detects malformed persisted rows and recovers after volume repair". It timed out at 120 s after the host repaired `patients.json`, with `last result: null`. The run reported 17 passed and 1 failed. The Node job passed.

## Root cause (test fixture, not production)

The test bind-mounts a host directory that it created at `/app/agent-home/memory`. On a Linux runner, that directory belongs to the runner (`1001:118`, mode `0755`, created under a `0700` mkdtemp parent). The image runs as `node` (`1000:1000`), and Linux bind mounts keep host ownership. So `node` can read the JSON files, but it can't create `vetscribe.sqlite`, its WAL/SHM files, `.storage-authority` or `backups/`. The SQLite authority never opens, and `/readyz` stays at 503 whatever the data contains.

- Diagnosis (`pr26-ci-red-linux-permission-diagnosis.log`): with **valid** rows in that fixture, `touch` as `node` fails with `Permission denied` and `/readyz` returns 503.
- So on Linux, the test's "malformed rows → 503" assertion passed for the wrong reason (unwritable storage), and repair could never reach 200.
- Docker Desktop on macOS maps bind-mount ownership, so the same test passed locally and hid the defect.

No production code changed. Readiness behaved correctly: storage the app can't write is unavailable storage.

## Fix (test-only)

- `test/helpers/shared-group-dir.js` creates the fixture directory with mode `2770` (owner and group only, setgid so new files keep the group) and data files with mode `0660`. It returns `--group-add <directory gid>` for `docker run`. The GID is read from the directory itself, so it works for any runner UID/GID. The fixture is not world-writable, and the container still runs as the image's `node` user. Nothing uses `chmod 777` or `--user` overrides.
- The malformed/repair test now uses the fixture. It also asserts that the app's storage is writable by `node` before relying on the 503, so the 503 must come from the malformed rows. Malformed → 503 plus live 200, then repair → 200 plus the `/api/patients` read, are all unchanged.
- Cleanup: the app creates `backups/legacy-import-*` directories owned by `node` with mode `0755`. The host can't remove those even though it shares the group, so cleanup first runs `find -delete` in a container as `node` (the identity that created them), then runs host `rm`. Cleanup is registered with `t.after` so a cleanup error can't mask a primary assertion failure.

## New tests (three levels)

| Level | Test | Covers |
|---|---|---|
| Unit | `test/container-writable-fixture.test.js` (4 cases) | Mode 2770 with no "other" bits; `--group-add` uses the directory's real GID; files are 0660 in the shared group; refuses to reuse an existing directory |
| Integration (Docker) | "PR26: bind-mounted clinic storage fixture is writable by the image's node user only through the shared group" | Container runs as `node`, reads, creates and rewrites through the group; host reads the repair and removes container files; **on Linux**, the same mount without `--group-add` is denied (the CI failure mode) |
| E2E (Docker) | Updated SEC-002 malformed/repair test | Writability precondition, then malformed 503 / live 200 → host repair → 200 and a patient read |

## Evidence and commands

Linux reproduction harness (macOS host, Docker Desktop 29.10.1, kernel 7.0.14-linuxkit aarch64): a privileged `docker:29-dind` daemon (`docker@sha256:4dda1d83…902b34`, server 29.10.2) with a shared `/work` volume. A runner image (`node:24` + docker 29 CLI + compose v5.8.1, Node v24.24.0) runs the tests as `-u 1001:118` with `TMPDIR=/work/tmp`, so bind-mount paths resolve to a real Linux filesystem with CI-like ownership:

```sh
docker run -d --privileged --name pr26-dind -e DOCKER_TLS_CERTDIR= -v pr26-work:/work docker:29-dind
docker run --rm --network container:pr26-dind -e DOCKER_HOST=tcp://127.0.0.1:2375 -e TMPDIR=/work/tmp \
  -u 1001:118 -v pr26-work:/work -w /work/repo pr26-linux-runner \
  node --test --test-concurrency=1 --test-timeout=300000 --test-name-pattern="<pattern>" test/docker/docker.docker.test.js
```

| Log | Result |
|---|---|
| `pr26-ci-failed-run-49009488686.log` | The CI failure as captured |
| `pr26-ci-red-linux-uid1001-original-test.log` | RED: the exact CI failure reproduced at the base SHA (`readiness did not recover…; last result: null`, about 121 s) |
| `pr26-ci-red-linux-permission-diagnosis.log` | RED: `node` gets `Permission denied`; valid data still gives 503 |
| `pr26-ci-red-unit-fixture-helper.log` | RED: unit test before the helper existed |
| `pr26-ci-green-linux-uid1001-focused-docker.log` | GREEN 3/3 (read-only, PR26 precondition, malformed/repair) |
| `pr26-ci-green-linux-uid1001-full-docker.log` | 18/19. The one failure is actionlint: the harness copy has no `.git`, so actionlint reports "no project was found". This is a harness limitation; the check passes in CI and on macOS |
| `pr26-ci-green-linux-uid1001-node.log` | `npm test` 250/250 |
| `pr26-ci-green-macos-full-docker.log` | `npm run test:docker` 19/19 (Docker Desktop, Node v24.20.0) |
| `pr26-ci-green-macos-node.log` | `npm test` 250/250 |

## Limitations

- The Linux check runs inside Docker Desktop's linuxkit VM through dind. It is not the GitHub `ubuntu-latest` runner itself, though it enforces the same bind-mount UID/GID semantics. The final confirmation is a green PR #26 CI run after the coordinator pushes.
- On macOS, the "denied without shared group" assertion is skipped (`process.platform !== "linux"`) because Docker Desktop doesn't enforce host ownership.
