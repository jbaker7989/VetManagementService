# Converge: #191 SEC-03b browser security headers

## Checklist (requirements quality)
- [x] Every AC names its observable outcome (headers per route family, HSTS matrix, browser behavior).
- [x] Every header value is fixed in spec Clarifications 1-3, with reasons for non-obvious choices.
- [x] Proxy topology covered: trusted and untrusted forwarded protocol, direct TLS, and the bundled TLS terminator.
- [x] Out of scope stated: no change to trust-proxy parsing, routes, UI code or request handling.
- [x] Each test level maps to ACs (plan.md table). Fixtures are synthetic. The browser fixture is benign (DOM markers only).

## Analyze (spec ↔ plan ↔ tasks ↔ code)
| Requirement | Implementation | Evidence |
| --- | --- | --- |
| AC1 central policy, early | `lib/securityHeaders.js`; `server.js` first `app.use` | integration (14 route cases + 400/500), e2e |
| AC1 framework fallbacks | `res.writeHead` reassertion | unit "reasserted"; integration non-API 404; mutation run (5 tests fail without it) |
| AC1 CSP content | `CONTENT_SECURITY_POLICY` | unit directive test; browser test (no UI violations) |
| AC1 HSTS via trusted proxy only | `req.secure` under `resolveTrustProxy` | unit 8-case matrix; integration HTTP/HTTPS/trusted/untrusted; e2e spawned server |
| AC1 deployed TLS proxy | `deploy/local-proxy.conf` upstream-absent `map` + `add_header ... always` | integration sync test; `nginx -t`; Docker SEC-002 (proxied single policy + HSTS; nginx-owned 413) |
| AC2 UI/API/redirect/error over HTTP | n/a | integration, e2e |
| AC2 real browser | n/a | `test/browser/security-headers.browser.test.js` (OIDC sign-in, data loads, inline script and eval blocked, zero app violations) |

## Decisions and findings
- Express `finalhandler` (unmatched non-API 404) and `serve-static` (directory redirects) set
  `Content-Security-Policy: default-src 'none'`, which lacks `frame-ancestors`. That is why the policy is reapplied at
  `writeHead` and not only set at the start of the request.
- `Referrer-Policy: no-referrer` was rejected: it makes browsers send `Origin: null` on same-origin POSTs, which the
  request guard refuses (`same-origin` chosen; the e2e and browser tests cover POST `/api/session`).
- The bundled nginx deliberately clears `X-Forwarded-Proto` (coordinator note); trust behavior is unchanged. HSTS for
  the HTTPS path is therefore emitted by nginx, only when the upstream response does not already carry it.
- The production deployment's own TLS terminator is operator-provided; the runbook states what it must emit.
- No `upgrade-insecure-requests`, no `includeSubDomains`/`preload` (conservative).

## Unresolved
- None for the ACs. Codex owns the full integrated suites (PostgreSQL, eval replays, archive, full Docker run).
