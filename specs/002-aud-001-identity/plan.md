# AUD-001 implementation plan

## Trust boundary

Use `openid-client` v6 for OIDC discovery and authorization code flow. Production issuer and exact callback URL must be HTTPS. A test-only dependency injection permits loopback HTTP for the synthetic test provider; there is no production environment bypass. Generate one-time state, nonce and S256 PKCE verifier per login, bind state to an opaque `__Host-vet-oidc` cookie and bounded in-memory pending-state entry, and consume it before the token exchange. Verify the signed ID token, issuer, audience, state, nonce, and verifier through the library. Map its validated subject to the stable staff ID, clinic and role from `VET_STAFF_MEMBERS`.

Create a random opaque staff cookie and process-local server session capped by both eight hours and ID-token expiry. Require that session for browser APIs; preserve registered machine bearer authentication as integration identity. Ignore request-body identity claims. Preserve anonymous identity for local mode. A clinic-scoped web instance cannot start without OIDC. API ownership binds agent sessions to staff ID and clinic.

## Clinic storage and service actors

Before readiness succeeds or protected API work runs, resolve the configured absolute `VET_DATA_DIR` (or the app's existing data volume) and atomically create or verify a `.clinic-id` marker. Use exclusive temporary creation plus a hard link so concurrent processes cannot overwrite an existing marker. Mismatch, unsupported marker type, or write failure makes readiness and API work fail closed. Keep one clinic per app volume.

Resolve HTTP machine clients from existing digest registration to their stable integration ID and scopes. The MCP process uses only host-provisioned `VET_MCP_INTEGRATION_ID` and clinic ID, never tool arguments. Write MCP audit to stderr, preserve stdout as protocol. Resolve scheduled/shutdown backups with the system `backup` actor.

Propagate actor through existing audit and change-log boundaries. Agent proposals retain the initiating actor; a staff decision records the reviewer separately on the persisted change. Keep old change lines readable and omit actor fields when no identity evidence exists.

## Test-first sequence

1. Unit-test identity resolution and invalid/ambiguous mappings.
2. Integration-test volume binding, request denial/spoof resistance, initiator/reviewer persistence, callback token rejection and MCP stdio actor.
3. End-to-end-test the OIDC authorization-code flow with a local RS256 provider, then call the normal clinic API and inspect the resulting audit event.
4. Implement identity and OIDC boundary, storage binding, and audit propagation.
5. Run focused identity and legacy request tests, full Node suite, Docker acceptance suite, and Spec Kit converge. Document that process-local OIDC sessions require one web instance until a shared session store is introduced.
