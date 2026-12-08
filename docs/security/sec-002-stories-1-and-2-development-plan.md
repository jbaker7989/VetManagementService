# SEC-002 development plan for Stories 1 and 2

Stories 1 and 2 are **Done** at P0 priority. This plan covers network binding, HTTP request checks, browser compatibility, and verification for the current no-login agent.

Both stories fall under the release gate for deployments with real patient data. Use synthetic records and a stubbed agent for verification. Follow the remaining SEC-002 release gates before deploying with real data. [SEC-002 feature and stories](prompt-injection-no-login-feature-and-stories.md)

## Deployment and client decisions

| Mode | Use | Access boundary |
| --- | --- | --- |
| Native Node on loopback | Fastest edit and debug cycle | App listens on loopback. |
| Docker Compose on loopback | Default for repeatable integration tests and the primary local deployment | App is published only on host loopback. |
| Docker Compose behind local HTTPS reverse proxy | Cloud-like verification for host validation, machine clients, streaming, and probes | Publish only the proxy on loopback in this topology. The app is reachable over the private container network. |
| Cloud staging | Promote the tested image after a provider is selected | Managed HTTPS ingress connects to a private app listener. Use synthetic data and one app replica with a persistent volume while the JSON store is in use. |

Use the same image and HTTP contract in the two Compose topologies and in cloud staging. Keep the proxy and app publication settings in separate Compose configurations or use an override that removes the app's host port. Verify the resolved configuration. A Compose profile can opt the proxy service in. [Docker Compose profiles](https://docs.docker.com/compose/how-tos/profiles/)

Preserve HTTP access for scripts and integrations through scoped machine credentials. Support infrastructure probes on dedicated health endpoints. Before implementation, inventory existing client names, methods, endpoints, and probe paths so their callers can be migrated alongside the server changes. Cloud provider and ingress details can be chosen later.

## Story 1 — Restrict network exposure by default

### Configuration and startup

1. **Validate configuration once, before opening a listener.** Preserve `PORT` and the default `3000`. Parse explicitly supplied values as decimal TCP ports in the range 1–65535. Use ephemeral ports only through the test harness. An unset `HOST` selects `127.0.0.1`. Treat a configured but empty or malformed value as a startup error. Separate bind addresses from browser-facing origins so Docker and proxies can use different internal and external addresses.
2. **Use an explicit bind policy.** Support IPv4 loopback and explicit IPv6 loopback. For LAN/VPN, accept a specific private address from documented ranges, initially IPv4 RFC 1918 or IPv6 ULA. Use standard IP parsing with a narrow allowlist of these ranges. Reject hostnames, scoped or mapped IPv6 forms, and special-purpose addresses outside the supported ranges. Require exact `ALLOW_PUBLIC_BIND=true` for a wildcard or publicly routable IP. Treat the flag as permission to bind only. The application cannot infer whether a private address is exposed through NAT, routing, or a proxy.
3. **Pass the validated address to Express.** Use an explicit host and numeric port. Report the effective address after the server starts. For config errors, occupied ports, and addresses absent from the machine, exit nonzero and report the setting to correct. Keep environment contents and credentials out of output.
4. **Align Docker with the native default.** Publish the Compose port on `127.0.0.1` on the host. Set the container's bind address and port explicitly so the Docker bridge can forward to it. Set `ALLOW_PUBLIC_BIND=true` inside the container for its wildcard listener. Set explicit browser origins for the published host port even when the internal port matches. Keep default Compose off host networking and avoid sharing its network with untrusted containers. Treat a different host port as a coordinated change to the browser-origin configuration. Verify the Docker engine's loopback behavior, including the documented local-network exposure on older engines. [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/)
5. **Exercise the HTTPS proxy topology locally.** Use a trusted local development certificate and explicit external browser origin. Forward the validated external `Host` and client `Authorization`. Disable response buffering for NDJSON and set read timeouts long enough for expected chat and upload traffic. Confirm the app has no published host port in this topology. For cloud staging, verify equivalent settings on the chosen ingress.
6. **Document supported access patterns.** Make `http://127.0.0.1:3000` the canonical quick-start URL. Verify `localhost` with normal browser behavior and document the IPv4 URL as the fallback for clients that only try IPv6. For LAN/VPN, document the specific bind address, matching browser origin, and firewall boundary. Keep public internet exposure with real patient data outside the supported deployment model.

## Story 2 — Enforce the HTTP request boundary

### Configuration and server checks

1. **Configure exact browser origins.** Introduce one setting, provisionally `ALLOWED_ORIGINS`, and derive the allowed authorities from it. For the default IPv4 loopback setup, include `http://127.0.0.1:<port>` and `http://localhost:<port>`. An explicit IPv6 loopback setup uses its bracketed URL. Non-loopback listeners require explicit origins. Accept only HTTP(S) origins with a host and optional port. Reject credentials, wildcards, paths other than an optional root slash in configuration, query strings, fragments, and malformed or ambiguous values. Normalize scheme, host case, IPv6 brackets, and default ports consistently. If one incoming authority could map to more than one configured origin, fail startup and require distinct authorities.
2. **Check the actual Host before static files and API routes.** Require one syntactically valid authority and map it to the one configured origin for this request. Examine headers before duplicate values can be discarded by Node. Apply strict syntax checks before URL normalization so unusual IP spellings, embedded delimiters, and trailing-dot aliases cannot turn into an allowlisted authority. Keep Express proxy trust off and ignore forwarding headers for this decision. Proxy deployments must preserve the validated external Host and enforce the configured scheme at the edge. [Node HTTP header handling](https://nodejs.org/docs/latest-v24.x/api/http.html#messageheadersdistinct) · [Express behind proxies](https://expressjs.com/en/guide/behind-proxies.html)
3. **Put the API check and JSON parser on the shared API router.** Order the request path as Host validation, API request validation, JSON parsing, then handlers. Move all four existing endpoints behind that boundary, including Express's implicit HEAD behavior for GET. Apply the same checks to future API routes by mounting them on this router. Check for unsupported request-target forms before routing. Keep ordinary static navigation available on valid hosts.
4. **Require same-origin evidence on the browser API path.** When present, `Origin` must be one well-formed serialized origin and match the origin selected by Host. Validate a present `Referer` by parsing its URL and comparing its origin, with no path-level matching. A mismatch, malformed or duplicate value, or opaque `Origin: null` fails closed, even if another header matches. When `Origin` is absent, a matching `Referer` is sufficient. For GET and HEAD only, also accept browser `Sec-Fetch-Site: same-origin` when both origin headers are absent. Reject a supplied cross-site or same-site signal for API requests. Fetch Metadata can be absent on plain HTTP LAN deployments, so verify the Referer path there if LAN is selected. [MDN Origin](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Origin) · [MDN Fetch Metadata](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Fetch_metadata)
5. **Require an application header on browser API calls.** Use a fixed custom header, `X-Requested-With: vet-agent`, to cover chat/upload and prevent unintentional direct retrieval of data routes through navigation or embeds. The header is a browser request check. Require JSON media type on chat and upload for both client paths, allowing the usual charset parameter. Preserve JSON body limits. Keep cross-origin preflights unapproved and CORS disabled. [MDN CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS)
6. **Keep rejection behavior predictable.** Return a generic `403` for boundary denials and `415` for unsupported POST media types after the boundary checks. Node may return `400` for malformed HTTP before Express sees it. Mark API data and rejection responses `Cache-Control: no-store`, including streaming responses. Preserve the existing NDJSON content type, incremental events, and session handling. Avoid logging raw headers, request bodies, or record data in denial paths.

### Scripts and integrations

- Keep the existing API URLs, JSON fields, NDJSON format, and session semantics. An explicit `Authorization: Bearer` header selects the machine-client path. The request still passes Host validation. Browser provenance headers on that path must be absent or valid for the selected origin. Reject malformed, duplicate, invalid, or revoked credentials with `401` and a bearer challenge. An authenticated client without the route's permission gets `403`. A rejected bearer request never falls through to the browser path.
- Give each client a unique high-entropy credential and explicit permissions. Separate patient and visit reads from chat and upload permissions because either POST can cause record changes. Apply permissions to matched handlers and methods, including HEAD. New endpoints require an explicit permission before machine clients can use them.
- Inject credentials via local development secrets or a cloud secret store. Store only credential digests and client labels in server configuration, compare digests in constant time, and support overlapping credentials during rotation. Keep tokens out of URLs, logs, browser storage, and images. Scripts use HTTPS off loopback. Use separate test credentials in integration tests.
- Keep stdio MCP available for clients that already use it. Before enforcing the new API boundary, update and smoke-test existing HTTP callers with the appropriate credentials. Inventory browser-based integrations separately. A browser integration that currently calls across origins must use its own server as the HTTP client.

### Health and readiness

- Add `GET /livez` for liveness and `GET /readyz` for readiness. Preserve `GET /health` as a readiness alias, with equivalent HEAD behavior. Use minimal, uncached responses. Liveness confirms the process can serve HTTP. Readiness returns `503` when the app is draining or a bounded check of its required storage location fails. Probes return no record data or configuration and make no model calls.
- Both endpoints validate Host but accept requests without UI headers or machine credentials. Configure probes to send a known authority. If the chosen platform cannot set Host, allow exact internal authorities scoped only to those probe routes. Check the permitted method and exact route before applying that rule. Use private routing for probes when supported. [Example of configurable probe Host headers](https://kubernetes.io/docs/concepts/workloads/pods/probes/#http-probes)

### Browser changes

- Update the shared request helper in `public/app.js` so chat, upload, and patient refresh all send the application header with relative same-origin URLs. Use it for any visit-list fetch added later. Keep normal browser provenance headers and test with this app's actual referrer policy.
- Check response status before rendering patient data. Use a short UI error for boundary failures and make sure chat controls recover after rejection or connection failure. Keep upload failure visible and preserve existing record-refresh and NDJSON behavior.
- Ship browser assets and server checks together. Ensure refresh revalidates the HTML and JavaScript so clients load the new header behavior. An already-open tab with older code may require one reload. Never replay a rejected or interrupted mutation automatically.

## Implementation order and review

1. Inventory local run commands, current Docker changes, scripts, integrations, and probe consumers. Take baseline browser and HTTP observations with synthetic data.
2. Add startup configuration, shared validation, and Story 1 tests. Keep the checks testable without opening a production listener or initializing a model. Update Docker and the local run reference together.
3. Add the Story 2 middleware, protected API router, machine-client permissions, and browser changes. Add the dedicated health routes and proxy smoke tests. Feed a stub store and agent through the real HTTP routes in tests. Check the boundary denies a request before reading records, parsing its body, or acquiring a model session. Document credential setup and update existing callers before enforcement.
4. Run the existing `npm test` and `npm run test:docker` CI checks. Run `npm run test:browser` with `QA_CHROME` pointing to a Chromium executable. Record the commands and observed results in the implementation review. [DEVOPS-001 CI story](../devops/docker-cicd-feature-and-stories.md)

## Verification matrix

| Area | Cases and expected results |
| --- | --- |
| Native startup | Default listener is IPv4 loopback and the UI opens. Explicit private LAN address works when assigned. Explicit IPv6 loopback works when supported. Wildcards and public addresses require the exact opt-in. Invalid/blank settings, missing interfaces, and occupied ports fail with useful diagnostics. |
| Docker startup | Build and start against synthetic memory. Confirm the effective host publication and successful access via loopback. Confirm the service is unreachable through the host's non-loopback interface from another machine or equivalent test network. Exercise a non-default host port with matching origins. Record which network checks the local Docker environment can perform. |
| HTTPS proxy | Only the proxy has a host-published port. Browser and bearer requests reach the app with the expected authority. NDJSON events arrive incrementally. Confirm unrelated hosts are denied, source headers are handled consistently, and probes work over the intended network path. |
| Authority | Accept configured host/port pairs and deliberate case and default-port normalization. Reject unknown, malformed, missing, repeated, or ambiguous authorities, unexpected ports, and unconfigured aliases. Confirm forwarded headers do not change the decision. |
| Provenance | Exercise a matching Origin, matching Referer fallback, and same-origin browser GET without Origin or Referer. Deny mismatches, malformed/duplicate/opaque values, absent evidence, wrong scheme or port, and a request from one configured alias to another. Check contradictory metadata and the plain-HTTP Referer case. |
| Browser controls | Confirm requests without the application header fail on reads and writes. Use a separate local test origin to confirm actual browser behavior without CORS access, including form, subresource, navigation, and preflight behavior against test routes and fixtures. Confirm ordinary access to the app UI still works. |
| Coverage and ordering | Exercise GET and HEAD for both data endpoints, both POST endpoints, OPTIONS, and routing aliases Express accepts. For every denied API path, assert the store and agent were untouched and no NDJSON stream started. |
| Machine clients | Exercise representative scripts and integrations with valid, missing, invalid, repeated, revoked, and rotated credentials. Verify read credentials cannot invoke chat or upload and browser access still works. Verify denial responses contain no patient data and credentials stay out of output and logs. |
| Probes | Verify credential-free GET/HEAD on the exact health paths, minimal responses, readiness `503` during drain or storage failure, and liveness independent of storage and model availability. Confirm a probe-only authority cannot be used for API or static requests. |
| Regression | Browser loads patient data, refreshes after writes, and handles successful streamed chat and CSV/JSON uploads with a stub agent. Verify incremental events, session continuity, rejected and malformed requests, body-limit responses, and recovery after a 403. Run in Chromium and Safari or Firefox to catch differences in request headers. |

## Completion and rollout

- Story 1 is complete when native startup, loopback Compose, and the local HTTPS proxy topology pass and README covers each supported deployment pattern.
- Story 2 is complete when the request matrix passes, including browser, script, integration, and probe checks, with no store or agent calls on API denials.
- Before cloud staging, confirm the ingress forwards Host and Authorization correctly, streams responses, and has a working readiness probe. Confirm the app port is private and the persistent volume and machine secrets are configured. Verify using the same image and synthetic fixtures used in local integration tests.
- Before replacing an existing local instance, record its browser URL and port. Roll out the reviewed server and assets together. If a deployment needs rollback, restore the prior bundle within the validated loopback or private boundary, or stop the listener until the configuration is corrected.

## QA results

- Node 24 passed 119 tests, including strict listener configuration, denied requests before storage or agent access, machine scope and session isolation, credential rotation, and readiness behavior.
- Docker passed 16 tests, including loopback publication, the local HTTPS proxy, bearer clients through ingress, readiness, and the structured upload NDJSON contract.
- Headless Chromium verified that the clinic UI displays synthetic patient data and a separate origin cannot read it. Cloud ingress and a second browser engine remain deployment verification items.
