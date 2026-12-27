# Converge: #260 HA-04 nginx E2E reaches the host on Linux Docker runners

**Base:** `6fb4518` (exact PR #253 head, `r16/integration`). **Branch:** `bug-260`. **Scope:** test helper, the HA-04 e2e proxy-start block, three new tests, one doc sentence. No production code and no shipped config changed.

## Change
- `test/helpers/nginxHostRoute.js` (new): `nginxHostRoutePlan` (Linux → `--network host`, upstream `127.0.0.1`, listen `127.0.0.1:<proxy port>`, nothing published; elsewhere → bridge, `--add-host host.docker.internal:host-gateway`, `-p 127.0.0.1:<proxy port>:8443`; `VET_HA04_PROXY_NETWORK` override), `replicaProxyConf` (rewrites only the two upstream addresses and the listen address, refuses unsafe plans, bad/duplicate ports and missing or ambiguous shipped lines), `startReplicaProxy` (`nginx -t` with the same network arguments, then start; throws with nginx's message and leaves nothing running).
- `test/ha04-replica-chat-e2e.test.js`: the proxy-start block uses the helper. Every HA-04 assertion (affinity, headerless routing, busy-then-recovered handover, no replay, single approval and proposal, transcript free of text, replacement replica recovery, no connection details in logs) is unchanged.
- `docs/devops/chat-transcripts.md`: one sentence on the per-platform route.

## AC results
| AC | Evidence | Result |
| --- | --- | --- |
| I1 / AC1 | Unit plan tests; integration reaches two `127.0.0.1` listeners through real nginx in bridge mode (macOS) and host mode (Linux container on the Docker VM) | Met locally; Linux CI run pending |
| I2 / AC2, AC3 | Unit refusals (public/wildcard/unmapped/wrong-mode hosts, non-loopback listen and publish, bad ports, missing/duplicate shipped lines); integration: unresolved upstream refused by `nginx -t`, no container left | Met |
| I3 | Unit `test/ha04-nginx-host-route-unit.test.js`, integration `test/ha04-nginx-host-route-integration.test.js`, e2e `test/ha04-replica-chat-e2e.test.js` | Met locally; Linux CI rerun pending |
| I4 / AC4 | HA-04 e2e passes on macOS bridge mode and Linux host mode with PostgreSQL 16; diff touches only the proxy-start block | Met locally; PR CI pending |

## Commands and counts (`evidence/`)
- Red (`red.log`): the three files fail with `ERR_MODULE_NOT_FOUND` for the helper. The reported defect itself is CI run 94 (`ci-run-94-red.log`: `host not found in upstream "host.docker.internal:43349"`).
- Green, macOS 26 / Docker Desktop 29.10.2 / Node 24 / PostgreSQL 16 container (bridge mode): `VET_PG_TEST_URL=… node --test test/ha04-nginx-host-route-unit.test.js test/ha04-nginx-host-route-integration.test.js test/ha04-replica-chat-e2e.test.js` → 8/8 pass.
- Green, Linux host mode: same command in `node:24-bookworm` with `--network host` on the Docker Desktop Linux VM, docker socket mounted, PostgreSQL 16 on `127.0.0.1:55432` in the VM's host network → 8/8 pass, plan `mode: host`.
- Related: `node --test test/ha04-replica-chat-unit.test.js test/ha04-replica-chat-integration.test.js test/obs03-slo-alerts-unit.test.js test/trust-proxy.test.js` → 41/41 pass. `git diff --check` clean.

## Platform limitation
Native Linux Docker Engine (the GitHub Ubuntu runner) is not available on this machine. Host mode was exercised in a Linux container sharing the Docker Desktop VM's host network, which is the same kernel networking the plan relies on, but not the runner itself. The `test` job on PR #253 (Ubuntu, `VET_PG_TEST_URL`, `npm test`) is the authoritative check and has not run on this revision yet. Rootless Docker or Docker Desktop on Linux need `VET_HA04_PROXY_NETWORK=bridge`.

## Not done here
Full `npm test` was not run; the change is limited to test plumbing. Issue #260 stays open until PR CI is green on the exact revision.
