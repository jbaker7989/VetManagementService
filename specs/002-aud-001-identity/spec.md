# AUD-001 S1 — Attribute staff, integrations, and system work

GitHub story: [#14](https://github.com/jbaker7989/VetManagementService/issues/14)

## User story

As a clinic administrator, I need a verifiable actor for each covered action so I can distinguish staff work from integrations and background services.

## Requirements

- **FR-1:** Resolve staff from validated OIDC issuer/subject and a server-controlled mapping to stable staff ID, configured clinic, and supported role.
- **FR-2:** Resolve HTTP machine credentials to the registered integration ID and configured clinic. Resolve stdio MCP from the trusted host configuration. Resolve scheduled backup work to a system service ID.
- **FR-3:** Represent unauthenticated local activity as anonymous, without inferring a person from IP, Basic auth, or a shared browser/session ID.
- **FR-4:** Browser request bodies and MCP tool arguments cannot set trusted actor, clinic, role, or scope.
- **FR-5:** Require a clinic-scoped web instance to have OIDC and bind it to a durable single-clinic storage volume. Refuse API work and readiness for a mismatched store.
- **FR-6:** Carry resolved actor metadata into agent tool audit, approval outcomes, direct clinic changes, MCP audit, and backup activity. Preserve initiator and reviewer separately when a staff reviewer approves a proposed write.
- **FR-7:** OIDC must validate signature, issuer, audience, state, nonce, and PKCE. Cookies are opaque, Secure, HttpOnly and SameSite=Lax. Errors and logs never expose tokens.

## Edge cases

Missing or partial OIDC settings; non-HTTPS production issuer/callback; invalid/duplicate subjects or staff IDs; unknown subject; corrupt signature; wrong state/nonce/audience; callback replay; duplicate cookie; cookie expiry/logout; malformed clinic ID; volume with no marker; volume bound to another clinic; missing MCP integration ID; request-body actor spoof; local anonymous mode; registered machine credential and scope.

## Automated verification mapping

- **Unit (AC: FR-1, FR-2, FR-3):** `test/clinic-identity.test.js` verifies staff mapping, unknown subject, machine/service/anonymous actors, and ambiguous/invalid configuration rejection.
- **Integration (AC: FR-2, FR-4, FR-5, FR-6, FR-7):** `test/audit-identity.test.js` verifies volume binding/mismatch, pre-auth API denial, approval initiator/reviewer persistence, invalid-token rejection, logout/replay, and a real MCP stdio call with host-configured integration identity.
- **End-to-end (AC: FR-1, FR-4, FR-6, FR-7):** `test/audit-identity.test.js` performs a synthetic authorization-code login, follows a protected browser session, submits a request with spoofed actor fields, and verifies the actual tool audit event uses the mapped staff ID and clinic.
