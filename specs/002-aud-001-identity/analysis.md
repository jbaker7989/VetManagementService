# AUD-001 S1 analysis

- The existing opaque browser session ID identifies a session owner string, not a person. It must not be interpreted as a staff identity.
- `lib/requestGuard.js` already validates machine bearer-token digests and scopes. Keep it as the integration authentication boundary and derive actor from its registered client record.
- The storage format is one patient/visit JSON pair. A shared database-style tenant filter would be misleading; use one trusted clinic per instance and atomically bind the on-volume marker.
- OIDC must use a maintained standards library. `openid-client@6.9.1` supports the project Node 24 runtime and built-in PKCE/nonce/state and ID-token checks. The configured provider remains external; synthetic tests use an RS256 local provider.
- Existing agent changes already flow through the approval gate and backup change log. Extend this context boundary to preserve initiator and reviewer, rather than logging free-form bodies or credentials.
- MCP stdio has no individual user credential boundary. In clinic deployments it therefore uses a stable host-provisioned integration ID and the host-configured clinic, with audit redirected to stderr.
- The OIDC session map is process-local. Document one web replica until a shared session store is added; current clinic volumes also remain single-clinic.
- Local runs with no clinic configuration retain anonymous behavior. Clinic-scoped web configuration fails closed without OIDC.
