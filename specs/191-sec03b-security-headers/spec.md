# Spec: SEC-03b browser response security headers (#191)

**Feature:** #172 SEC-003 · **Type:** deterministic, P1, 2 pts · **Depends on:** none ·
**Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-13.md` (#191; #191 owns HTTP header wiring)

## User story
As a clinic, I want the browser to enforce a strict content policy, so that an injected script or framing attack has
no effect.

## Acceptance criteria (issue, expanded by the round 13 plan)
- **AC1 Central policy on every route.** One response policy (`lib/securityHeaders.js`), installed as the first app
  middleware, covers static files, API responses, OIDC redirects, probes, errors and the framework's own fallback
  responses (Express `finalhandler` 404s and `serve-static` directory redirects, which otherwise replace the CSP).
  Every response carries:
  - `Content-Security-Policy` with no inline or eval script (`script-src 'self'`), `frame-ancestors 'none'`,
    `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, and only the sources the UI actually uses;
  - `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, a restrictive `Permissions-Policy`, and the
    legacy `X-Frame-Options: DENY`.
- **AC1 HSTS behind TLS only.** `Strict-Transport-Security` is sent only when the request is TLS as resolved by the
  existing trusted-proxy boundary (Express `req.secure` with `TRUST_PROXY` from `lib/trustProxy.js`): a direct TLS
  socket, or `X-Forwarded-Proto: https` from a trusted hop. Direct HTTP and an untrusted forwarded protocol never get
  it. The deployed nginx TLS proxy (`deploy/local-proxy.conf`) adds the same policy, including HSTS, to responses it
  owns (for example its own 413 or 502) and to any response that lacks it, without duplicating the app's headers.
- **AC2 Tests.** UI, API, redirect and representative error headers are asserted over HTTP; a real headless browser
  shows the normal page initializes through OIDC sign-in with its expected requests, and that the policy blocks an
  unapproved inline script while approved scripts run.

## Clarifications
1. *Sources the UI needs.* Audit of `public/`: module scripts from self (including dynamic `import("./rx.js")`), the
   Google Fonts stylesheet and font files, a `data:` SVG favicon, `blob:` object URLs for audit export downloads
   (navigation, not a fetch), same-origin `fetch` only, CSSOM style writes (`el.style.height`, allowed by CSP), no
   inline `<script>`, no `style=` attributes, no inline handlers, no frames. Policy:
   `default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self'
   https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none';
   form-action 'self'; frame-src 'none'; frame-ancestors 'none'`. No `upgrade-insecure-requests` (it would break
   plain-HTTP development and loopback use).
2. *Referrer-Policy value.* `no-referrer` would make Chromium send `Origin: null` on same-origin `POST` fetches (Fetch
   spec origin serialization), which the request guard rejects; `same-origin` keeps same-origin requests intact and
   sends nothing to external links (pi.dev, eCFR) or the IdP.
3. *HSTS value.* `max-age=31536000` without `includeSubDomains` or `preload`: the clinic host must not decide for
   sibling subdomains.
4. *OIDC.* Sign-in is top-level navigation (302 to the IdP, 302 back); CSP does not govern it. The IdP's pages are its
   own. `form-action 'self'` is safe because no form posts off-origin.
5. *Precedence.* The app's policy is authoritative for app responses: a later framework header (`default-src 'none'`
   from `finalhandler`) is replaced when headers are written. Route-specific headers that are not part of the policy
   (`Cache-Control`, metrics `Content-Type`) are untouched.
6. *Scope.* Response headers only; no change to trust-proxy parsing, routes or UI code.

## Non-functional rules
- Tests use synthetic fixtures, loopback servers, a fixture OIDC provider and a throwaway self-signed certificate.
- The benign script fixture only sets a DOM marker.
