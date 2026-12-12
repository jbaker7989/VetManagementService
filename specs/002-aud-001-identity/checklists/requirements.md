# AUD-001 S1 requirements checklist

- [x] Scope is linked to story #14 and limited to its trusted actor and clinic boundary.
- [x] Provider choice is explicitly OIDC, using one server-configured issuer.
- [x] Staff, machine, MCP and system IDs come from trusted configuration or verified OIDC claims.
- [x] Actor, clinic, role and scope are never accepted from browser or tool arguments.
- [x] Tests cover unit, integration and end-to-end levels, including invalid signature, replay, logout, and clinic mismatch.
- [x] OIDC secrets and callback URLs are documented without putting credentials in source.
- [x] Single-clinic volume binding, local anonymous mode and horizontal-session limitation are documented.
