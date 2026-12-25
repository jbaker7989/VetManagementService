# Implementation plan

Read constitution, complete round 6 plan, issue and existing authentication/rate-limit/proxy tests. Add lib/trustProxy.js for strict parsing with node:net; configure Express once at app construction. Extend createRateLimiter with a keyFor(req, res) option preserving its existing default, window and Retry-After behavior. Wire authenticated chat/upload keys after API authentication and preserve locals through the audit refusal wrapper. Keep Ask Rx unchanged.

TDD: first reproduce staff bucket sharing via real OIDC/HTTP/SQLite. Add isolated callback/window and trust parser tests; add anonymous forwarded-header/audit integration and full staff/machine HTTP entry-point tests. Update nginx and documentation, append the new variable to .env.example without reading existing environment files. No new routes, UI or storage changes.

Checklist/analyze: only allowed files plus new artifacts/tests; no request-supplied identity; key namespaces cannot collide; no arbitrary Express trust strings; audit refusal remains durable; no new dependency. Required gates are npm test and both recorded eval suites. Inspect Docker rehearsal and run only if a Docker daemon is available.

Review correction: remove /0 normalization, refuse trust-all prefixes before Express configuration, and treat empty/whitespace values as no trust. Replace the old zero-prefix acceptance test and add isolated parser, Express startup and real HTTP/SQLite regressions. Check real subnet boundaries (10/8, 172.16/12, fd00::/8), preserve all other configuration validation, align operator documentation and rerun full tests plus both recorded replays.
