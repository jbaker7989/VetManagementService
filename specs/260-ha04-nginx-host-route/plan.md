# Plan: #260

## Design
- **D1** Route plan helper (FR1), modelled on `prometheusNetworkPlan`: `{ mode, upstreamHost, listen, dockerArgs, probeArgs }`. `probeArgs` are the network args without `-p` (used for `nginx -t`).
- **D2** Config generator (FR2): find exactly one `    server app1:3000 `, one `    server app2:3000 ` and one `    listen 8443 ssl;` line; replace the address only; check every other line is identical; refuse otherwise.
- **D3** Guards (AC2): mode in `{host, bridge}`; upstream host is `127.0.0.1` in host mode and `host.docker.internal` in bridge mode; ports are integers 1–65535, upstream ports distinct and different from the proxy port; host-mode listen is `127.0.0.1:<port>`; bridge publish is `127.0.0.1:<port>:8443`.
- **D4** Proxy start (FR3): `nginx -t` with `probeArgs`, then `docker run -d --rm --name … dockerArgs mounts image`; throws with stderr on failure.
- **D5** E2E (FR4): replace the inline replace/`docker run` with D1–D4.

## Tests
- Unit `test/ha04-nginx-host-route-unit.test.js`: plan per platform/override; generated config diff; every refusal.
- Integration `test/ha04-nginx-host-route-integration.test.js` (Docker boundary): two `127.0.0.1` HTTP listeners behind the generated config in a real nginx container with the platform plan; requests through TLS reach both host listeners; an unresolvable upstream is refused before start.
- E2E `test/ha04-replica-chat-e2e.test.js`: real HA-04 PostgreSQL + nginx scenario through the helper.
