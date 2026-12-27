# Spec: #260 HA-04 nginx E2E reaches the host test server on Linux Docker runners

**Issue:** [#260](https://github.com/jbaker7989/VetManagementService/issues/260) (bug). **Base:** `6fb4518` (exact PR #253 head, `r16/integration`). **Plan:** `plan-development-rounds-17-18.md`, cross-story engineering gates (new bug found while validating round 16).

## Story
As a maintainer, I want the HA-04 PostgreSQL + nginx end-to-end test to run on the repository's Linux CI runners and on macOS Docker Desktop, so PR #253 is gated by the real replica failover scenario instead of failing on test plumbing.

## Reported defect
CI run 94 (PR #253, job `test`, Ubuntu runner, Docker Engine) ran `test/ha04-replica-chat-e2e.test.js`. The test rewrote the shipped `deploy/replicas-proxy.conf` upstreams to `host.docker.internal:<port>` and ran `nginx -t` in `nginx:stable-alpine` on the default bridge. Docker Engine on Linux does not define `host.docker.internal`, so nginx failed: `host not found in upstream "host.docker.internal:43349"` (`evidence/ci-run-94-red.log`). Adding `--add-host host.docker.internal:host-gateway` alone is not enough: on Linux that alias is the bridge gateway IP, which cannot reach replicas bound to `127.0.0.1`.

## Live acceptance criteria (GitHub, verbatim)
- **I1.** The nginx container can reach the host test server on supported Linux Docker runners and macOS Docker Desktop.
- **I2.** Resolve the host gateway/route portably and refuse unsafe or unresolved upstream configuration before the test proceeds.
- **I3.** Add a unit test for generated nginx upstream configuration, an integration test for the Docker host mapping, and an end-to-end rerun of the HA-04 PostgreSQL + nginx scenario on Linux CI.
- **I4.** Keep the HA-04 replica failover assertions intact and pass all PR CI jobs on the exact revision.

## Acceptance criteria
- **AC1** (I1, I2) A route plan picks how the proxy container reaches host listeners: Linux Docker Engine uses `--network host` with upstreams on `127.0.0.1` and nginx listening on `127.0.0.1:<proxy port>` (nothing published); Docker Desktop (macOS, Windows) uses the default bridge, `host.docker.internal` mapped with `--add-host host.docker.internal:host-gateway`, and the TLS port published on `127.0.0.1` only. Replicas stay bound to `127.0.0.1` in both modes.
- **AC2** (I2) The generated proxy config is the shipped file with only the two upstream `server` addresses and the `listen` address changed. Generation refuses an unknown mode, an upstream host outside the mode's allowed host, invalid or duplicate ports, a non-loopback listen address, and a shipped file whose expected lines are missing or ambiguous.
- **AC3** (I2) Before the scenario proceeds, nginx's own parser (`nginx -t`) runs with the same network arguments, which resolves the upstream names; an unresolved upstream stops the test with nginx's message. The proxy is then probed until it answers through to a host listener.
- **AC4** (I3, I4) The HA-04 e2e uses the plan and the generated config; every replica failover, affinity, approval, audit and log assertion is unchanged.

## Functional requirements
- **FR1** (AC1) `test/helpers/nginxHostRoute.js` exports `nginxHostRoutePlan({ platform, env, proxyPort })`. Default mode is `host` on Linux and `bridge` elsewhere. `VET_HA04_PROXY_NETWORK=host|bridge` overrides (Docker Desktop on Linux, rootless Docker); any other value throws.
- **FR2** (AC2) `replicaProxyConf(shipped, plan, [portA, portB])` returns the config or throws. Every other line equals the shipped line.
- **FR3** (AC3) `startReplicaProxy({ plan, confPath, tlsDir, name })` runs `nginx -t` then `docker run -d --rm`, and throws with nginx's stderr on a parse or resolution failure. It returns a `stop()` cleanup.
- **FR4** (AC4) The e2e file changes only its proxy-start block and the header comment.

## Clarifications (`/speckit.clarify`)
- **Q1. Why not bind replicas to the bridge gateway IP on Linux?** It would widen the replicas' listener from loopback to a host interface reachable by every container. Host networking keeps every listener on loopback, matching the OBS-03 Prometheus precedent (`test/helpers/prometheus.js`, `docs/devops/slo-alerts.md`).
- **Q2. Why rewrite `listen`?** With host networking, a fixed 8443 would bind every host interface and collide across parallel runs. It is rewritten to `127.0.0.1:<allocated port>`. In bridge mode it stays 8443 and is published on `127.0.0.1` only.
- **Q3. Does the shipped production config change?** No. Only the test's generated copy differs.
- **Q4. Platform limits?** Linux host mode cannot be run natively on this macOS machine. It is exercised here inside a Linux container on the Docker Desktop VM with host networking (see `converge.md`), and on the GitHub Ubuntu runner in CI.

## Requirements checklist (`/speckit.checklist`)
- [x] Every AC maps to unit, integration and e2e tests (`tasks.md`).
- [x] No listener binds a non-loopback address in either mode; published ports are `127.0.0.1` only.
- [x] Synthetic data only; no network model call.
- [x] HA-04 assertions unchanged (FR4; diff reviewed).
