# AUD-001 staff identity and clinic storage setup

Clinic-scoped web instances require OIDC and a single clinic identity. Each web or MCP instance must have its own persistent data directory. The directory is bound on first use by an atomic `.clinic-id` marker; reusing it for another clinic makes the instance unready and blocks API work. Back up and restore the marker together with its data volume.

Configure the provider's issuer URL, client ID, and exact callback URI `https://<clinic-host>/auth/callback`. Use HTTPS for the issuer and public callback, register the callback exactly at the provider, and provide a confidential client secret when the provider issues one. Keep secrets in the deployment secret store, never in the repository.

Map provider subjects to stable internal staff IDs and clinic roles with `VET_STAFF_MEMBERS`, for example:

```json
[{"sub":"provider-subject-123","id":"staff-017","role":"veterinarian","clinicId":"north"}]
```

The JSON must be supplied as one environment value. Supported roles are `admin`, `veterinarian`, and `staff`. The configured subject is matched exactly against the validated OIDC issuer and subject. Do not use email as a stable ID. Remove access by removing the subject from the mapping and restarting the service, which also clears the in-memory login sessions. Staff sessions last no longer than eight hours or the ID token expiry.

The HTTP service retains one clinic per instance and store volume. Do not mount the same clinic volume into two unrelated clinics or multiple web instances that need shared login sessions. The current OIDC session map is process-local and requires a shared session store before horizontally scaling the web service.

For a clinic-scoped stdio MCP process, configure a stable, host-controlled `VET_MCP_INTEGRATION_ID` and the same clinic ID and data directory. MCP audit lines are written to stderr to preserve protocol stdout. The MCP process binds the same durable clinic marker before serving tools. Request bodies and MCP tool arguments do not set actor or clinic identity.

Local development without `VET_CLINIC_ID` remains anonymous. The test-only loopback OIDC option is injected in tests and is not an environment setting. Do not enable clinic data until the identity provider, staff subject map, isolated persistent volume, HTTPS ingress, and operational secret store have been configured and verified for the deployment.
