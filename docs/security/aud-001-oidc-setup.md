# AUD-001 staff identity and clinic storage setup

Clinic-scoped web instances require OIDC and a single clinic identity. Each web or MCP instance must have its own persistent data directory. The directory is bound on first use by the database meta key `clinic_id`, enforced write-once by database triggers; reusing it for another clinic makes the instance unready and blocks API work. A legacy `.clinic-id` is copied into meta and renamed `.clinic-id.migrated` on first access; any mismatch fails readiness. Back up and restore the database and retained migration file together with the volume.

Configure the provider's issuer URL, client ID, and exact callback URI `https://<clinic-host>/auth/callback`. Use HTTPS for the issuer and public callback, register the callback exactly at the provider, and provide a confidential client secret when the provider issues one. Keep secrets in the deployment secret store, never in the repository.

Map provider subjects to stable internal staff IDs and clinic roles with `VET_STAFF_MEMBERS`, for example:

```json
[{"sub":"provider-subject-123","id":"staff-017","role":"veterinarian","clinicId":"north"}]
```

The JSON must be supplied as one environment value. Supported roles are `admin`, `veterinarian`, and `staff`. The configured subject is matched exactly against the validated OIDC issuer and subject. Do not use email as a stable ID. Remove access by removing the subject from the mapping and restarting the service. Sessions are kept in the clinic database (#139), so a restart no longer signs staff out, but every request re-checks the session's subject against the current mapping: after the restart, a removed subject's sessions are refused at once, and a changed role needs a new sign-in. Staff sessions last no longer than eight hours or the ID token expiry.

The HTTP service retains one clinic per instance and store volume. Do not mount the same clinic volume into two unrelated clinics. Sign-in state and session state are durable in the clinic database (#139): OIDC login states (single use, keyed by a hash of the state, with the nonce and PKCE verifier sealed under it), staff sessions (keyed by a hash of the cookie), chat sessions, pending uploads and approvals, integration-proposal outcomes and rate-limit windows. They survive a restart, and several web replicas on one PostgreSQL database (`VET_STORAGE=postgres`) share them, so a sign-in, a session, a pending approval and a rate limit work on every replica. A replayed callback is refused on every replica. Pending approvals are no longer cancelled at shutdown; they stay pending until staff decide them or they expire. With SQLite the database file belongs to one host, so run a single web process per volume.

For a clinic-scoped stdio MCP process, configure a stable, host-controlled `VET_MCP_INTEGRATION_ID` and the same clinic ID and data directory. MCP audit lines are written to stderr to preserve protocol stdout. The MCP process binds the same durable clinic marker before serving tools. Request bodies and MCP tool arguments do not set actor or clinic identity.

For scoped HTTP proposals, set `VET_MCP_API_URL` to the running web API origin (for example `https://clinic.example.test`, without a path, query or embedded credentials) and `VET_MCP_API_TOKEN` to a dedicated machine bearer credential held in the secret store. On the web service, add its SHA-256 digest to `VET_API_CLIENTS` with explicit `propose` permission and the UTC expiry as whole Unix seconds:

```json
[{"id":"mcp-clinic","sha256":"<64 lowercase hex characters for the token digest>","permissions":["propose"],"exp":1800000000}]
```

Production requires expiry on each machine record. To stage the next token under the same integration ID, follow the [rotation runbook](credential-rotation.md#machine-api-tokens).

Set the MCP host's `VET_MCP_INTEGRATION_ID=mcp-clinic` to that same client ID. The MCP process uses authenticated `GET /api/me` to verify the bearer-backed ID and clinic before starting its workflow when HTTP settings are supplied and MCP has `propose` permission. A mismatch, missing credential, rejected credential, unavailable API or older API without identity metadata refuses startup with a value-free diagnostic. Start the web service first, then MCP; restart MCP after changing the credential or either configured ID. The MCP host does not need a copy of `VET_API_CLIENTS`. Propose-scoped clients receive only their own stable integration/clinic IDs on `/api/me`, with no staff capability granted.

`VET_MCP_PERMISSIONS` controls local tool access (`read,upload,propose` by default). These permissions are independent of the web bearer client's scopes. Scoped upserts always enter the web service's existing staff approval queue and never fall back to direct writes; grant `propose` on both sides. Scoped MCP without HTTP settings can still serve reads and intake; upserts fail until HTTP proposal settings are configured. API availability is checked again for each proposal.

## Operating mode (`VET_MODE`, #190)

Every process states its mode. Production (the Docker image default) refuses to start unless the clinic identity and
the staff sign-in settings in this document are configured; startup lists every missing or invalid setting by name,
never by value. `VET_OIDC_CLIENT_SECRET` is needed for a confidential client; a public client signs in with PKCE alone.

| `VET_MODE` | Where it is set | Staff identity | Approvals and prescriptions | Shown to staff |
|---|---|---|---|---|
| `production` | Docker image default (`ENV VET_MODE=production`); the default in `docker-compose.deploy.yml` | Required: startup refuses without `VET_CLINIC_ID`, `VET_OIDC_ISSUER`, `VET_OIDC_CLIENT_ID`, `VET_OIDC_REDIRECT_URI` and a non-empty, valid `VET_STAFF_MEMBERS` | Only a signed-in staff member; prescriptions only by the linked veterinarian | Nothing extra |
| `development` | `.env.example`; `docker-compose.yml`; test helpers; `vars.VET_MODE` for the staging or dev environment only | Optional (anonymous local mode without `VET_CLINIC_ID`) | Anonymous local approval without `VET_CLINIC_ID` ("Local development approval") | One startup line, "VetScribe is running in DEVELOPMENT mode: not for real clinic data", and a page banner |
| missing or anything else | | Startup refuses with a value-free message naming `VET_MODE` | | |

MCP writes need a clinic identity in every mode; there is no unscoped direct-write mode. `VET_MCP_DIRECT_WRITES` was
removed in round 11 (#208): see [deprecations.md, row 3](../product/02-planning-and-alignment/deprecations.md).

Local development (`VET_MODE=development`) without `VET_CLINIC_ID` remains anonymous. The test-only loopback OIDC option is injected in tests and is not an environment setting. Do not enable clinic data until the identity provider, staff subject map, isolated persistent volume, HTTPS ingress, and operational secret store have been configured and verified for the deployment.
