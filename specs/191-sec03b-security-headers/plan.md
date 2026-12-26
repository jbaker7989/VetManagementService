# Plan: #191 SEC-03b browser security headers

## Design
- `lib/securityHeaders.js` exports `CONTENT_SECURITY_POLICY`, `HSTS_VALUE`, `securityHeaders({ tls })` (pure: the
  header map for one response) and `securityHeadersMiddleware()`. The middleware sets the policy on the response,
  adds HSTS when `req.secure` (Express resolves it from the socket and, only for trusted hops, `X-Forwarded-Proto`,
  using the `trust proxy` value from `resolveTrustProxy`), and wraps `res.writeHead` for that response so the policy is
  reasserted when headers are flushed. That covers `finalhandler` and `serve-static`, which set their own
  `Content-Security-Policy: default-src 'none'` without `frame-ancestors`.
- `server.js` installs it as the first `app.use`, after `app.set("trust proxy", ...)` and before request IDs, metrics,
  the host check, probes, OIDC routes, the API router, static files and error handlers.
- `deploy/local-proxy.conf`: nginx `map`s on `$upstream_http_*` emit each policy header only when the upstream
  response lacks it (nginx omits an `add_header` whose value is empty), with `always` so error statuses are covered.
  HSTS is emitted by nginx because it terminates TLS and deliberately clears `X-Forwarded-Proto`.

## Tests (test-first)
| Level | File | Covers |
| --- | --- | --- |
| Unit | `test/security-headers-unit.test.js` | Header values, CSP directives, HSTS only with `tls`, `req.secure` selection for direct HTTP/HTTPS and trusted/untrusted `X-Forwarded-Proto` under the real `resolveTrustProxy` + Express request (AC1) |
| Integration | `test/security-headers-integration.test.js` | Real `createApp` over HTTP and HTTPS: `/`, `/index.html`, `/app.js`, `/styles.css`, `/livez`, `/readyz`, `/api/config`, `/api/patients` 403, API 404, non-API 404 (finalhandler), 400 malformed JSON, 403 host refusal, OIDC `/` and `/auth/login` redirects; HSTS matrix (AC1, AC2) |
| End-to-end | `test/security-headers-e2e.test.js` | Spawned `node server.js` with `TRUST_PROXY`: forwarded https gets HSTS, plain and spoofed-from-untrusted do not; UI/API/error headers (AC1, AC2) |
| End-to-end (browser) | `test/browser/security-headers.browser.test.js` | Chromium: real app with OIDC sign-in initializes under the real CSP (patients load, session POST works); a synthetic page with the real CSP runs the approved module script and blocks the benign inline script and framing (AC2) |
| Docker (supplement) | `test/docker/docker.docker.test.js` SEC-002 | nginx proxy: proxied response has single CSP + HSTS; proxy-owned 413 has the policy (AC1) |
