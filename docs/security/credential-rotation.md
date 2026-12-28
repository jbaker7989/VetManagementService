# Credential and key rotation

Use the deployment secret store and keep a versioned reference to the previous credential until the new one is verified. Do rotations one credential family at a time. Move the relevant expiry records forward only after verifying the cutover. For a compromised credential, revoke it as soon as the incident response requires and recover using a fresh credential.

## Machine API tokens

1. Generate a high-entropy, URL-safe bearer token in a protected local shell or secret manager and store it there. Compute its SHA-256 digest without putting the value in shell history or command arguments. The app accepts a 32–256 character bearer token made up of letters, digits, underscores and hyphens.
2. Add a second record to `VET_API_CLIENTS` alongside the current one. Keep the same integration `id` and permissions, supply the new lowercase hexadecimal `sha256`, and set `exp` to the UTC Unix deadline in whole seconds. The records have the form `{"id":"mcp","sha256":"<64 lowercase hex characters>","permissions":["propose"],"exp":<Unix seconds>}`. Every production record, including the metrics-read credential, needs an expiry. The server denies the token at the exact expiry time. Keep replica clocks synchronized.
3. Roll the new server configuration across every replica before updating callers. Verify both tokens work on the appropriate scoped endpoint during overlap. For MCP, check `GET /api/me` returns the same integration ID with either token, then update the MCP worker's `VET_MCP_API_TOKEN` and restart it. For monitoring, update Prometheus's bearer secret and verify the `/api/metrics` scrape stays up.
4. After every caller has switched, remove the old record and roll all replicas again. Verify the old bearer receives 401 and the new one still works. An expired known bearer also returns 401 and records `credential_expired` in the durable audit.
5. For rollback during overlap, point callers back at the old unexpired token. If you removed its record, restore that record across the servers first. Use a fresh token if the old one is expired or compromised.

## Staff OIDC client secret

1. Create a new secret on the existing confidential OIDC client. Keep the original active during overlap if the identity provider supports multiple secrets. If the provider replaces the secret immediately, schedule a sign-in maintenance window and prepare the deployment update before generating it.
2. Put the new value in the deployment secret store under `VET_OIDC_CLIENT_SECRET`. Roll the app replicas one at a time so each process loads the new value before it starts accepting sign-ins. Apply the same update to any standby configuration.
3. Start a fresh browser sign-in through each serving replica and confirm that the callback establishes a staff session and opens a restricted page. An already signed-in browser does not exercise the token exchange. Revoke the old secret after all replicas are verified.
4. For rollback, restore the previous still-valid secret at the IdP and in deployment configuration, then roll the app and verify a fresh sign-in. If the provider cannot restore that secret, generate another and repeat the rollout.

## PostgreSQL owner, app and archive-reader roles

Rotate the roles in this order during a maintenance window. PostgreSQL has one password per LOGIN role. Existing authenticated sessions can continue, but a pool that opens a connection using the previous password will fail until its configuration is updated.

| Order and role | Update after changing the role password | Verify with a fresh connection |
| --- | --- | --- |
| 1. Schema owner / migrator (the deployment's `POSTGRES_USER`, `vetscribe` in Compose) | Stage `VET_PG_OWNER_PASSWORD` and update `VET_PG_MIGRATE_URL` and other owner-job connection secrets. Pause migration jobs during cutover. | Connect as the owner and run the normal migration check on the already current schema. |
| 2. App (`vetscribe_app`) | Stage `VET_PG_APP_PASSWORD` and update the app and archive writer `DATABASE_URL` in the deployment secret store. Drain and restart one replica at a time using the [production runbook](../devops/production-runbook.md) where replica draining is deployed. With one replica, perform a planned restart. Refresh PgBouncer client and backend credentials too if deployed. | Confirm `/readyz` returns 200 after each restart and that a scoped HTTP read succeeds. A stale pool may report 503 during cutover. |
| 3. Archive reader (`vetscribe_archive_reader`) | Pause the archiver schedule, update `VET_ARCHIVE_READER_DATABASE_URL` and restart the archiver with the secret before resuming. | Confirm the reader can read the two retained tables and run the normal archive health and verification checks. |

For each role, connect from a trusted host using an authorized database operator. Run psql's interactive `\password <role>` to perform the `ALTER ROLE … PASSWORD` change without putting the plaintext in SQL history or command-line arguments. Apply the corresponding secret immediately, reopen the affected pools or jobs, verify service, and then move to the next role. Changing Compose's bootstrap secrets alone does not change passwords in an initialized database. Preserve grants and use a separate administrative session throughout. To roll back a failed stage, use `\password` to restore the previous valid password, restore that version in the secret store, restart affected consumers and repeat the fresh-connection checks. [PostgreSQL 16 ALTER ROLE](https://www.postgresql.org/docs/16/sql-alterrole.html)

## Archive signing keys

1. Pause the writer and check [archive health](../devops/archive-runbook.md). Resolve any uncertain batch with `reconcile` before the cutover. Preserve all checkpoint data, including any prepared batch bytes.
2. Generate a new Ed25519 pair on a trusted host with a new stable ID. For example, in a protected staging directory use `umask 077`, `openssl genpkey -algorithm Ed25519 -out next.key.pem`, then `openssl pkey -in next.key.pem -pubout -out next.pub.pem`. Install the private file only where the archive writer reads it. Keep the public file alongside the earlier public keys in the operator configuration.
3. Update `signing` in the JSON passed to `node scripts/archive.js … --config <file>`. Replace the legacy `publicKeyFile` with `verifyKeyFiles`, a map of ID to PEM file path, relative to the config. Include the public key and exact manifest ID for every retained batch. First distribute the new public keyring to verification, reconcile and restore jobs. Keep the original `keyId` and `privateKeyFile` on the writer at this stage. The legacy single-key form still works for archives that use one ID.
4. Then switch the writer's `keyId` and `privateKeyFile` to the next pair. Its keyring must contain that ID and match the private key. A two-key configuration after switching looks like

   ```json
   {
     "keyId": "archive-2027",
     "privateKeyFile": "next.key.pem",
     "verifyKeyFiles": {
       "archive-2026": "previous.pub.pem",
       "archive-2027": "next.pub.pem"
     }
   }
   ```

5. Resume the writer, run a cycle with new events, and use the operator identity to run `verify`. Verify both historical and new ranges. Exercise `restore` into a separate empty directory when performing a drill. Missing, malformed and unknown IDs are reported as `signature_key_missing`, `signature_key_invalid` and `signature_key_unknown`.
6. If the writer cutover fails, pause it and restore the old current ID and private key if safe. Keep **both** public keys configured even after rollback, since a new batch might already have committed. Keep historical public keys for the lifetime of their batches and keep copies with the restore configuration. Retire the old private key under your key custody policy after confirming the cutover.

## Model provider key

1. Issue a new key for the same provider project with the same required access, limits and model availability. Leave the old key active during the rollout when supported.
2. Update `OPENROUTER_API_KEY` or `OPENAI_API_KEY` in the deployment secret store for the affected provider. If the deployment supplies credentials through a mounted provider configuration, update that same source. Restart the app replicas or model workers in order so each reloads the configuration.
3. Verify the replacement on each serving replica with an approved synthetic chat turn. Confirm operational diagnostics attribute the turn to the provider that was rotated, since a successful fallback could mask a bad key. Revoke the old key after confirming the change.
4. For rollback, restore the previous active secret and roll the affected workers again. Issue a new key if the previous one has been revoked.

## Expiry alerts

`vet_credential_expiry_seconds{kind,id}` on the protected `/api/metrics` scrape reports seconds remaining. For `kind="machine_token"`, `id` is the 1-based slot in the deployed `VET_API_CLIENTS` array (up to 256 entries), including the positions of development entries without expiry. Compare slot order across replicas during a rollout. The gauge exposes no configured client ID, digest, credential or path.

Set `VET_TLS_CERT_FILE` or `VET_OIDC_CERT_FILE` to a mounted PEM containing the public leaf certificate for TLS or OIDC, respectively, when it is available to the app. The scrape rereads the file and reports `kind="certificate"` with `id="tls"` or `id="oidc"`. For certificates held only by a proxy or identity provider, use the [OBS-03 external probe](../devops/slo-alerts.md#ops-probe), which also reports unreadable certificates. Use the probe inventory for other expiry dates, including the OIDC client secret, model credentials and externally managed database credentials.

The `VetScribeAppCredentialExpiring` alert uses the lowest reported value across replicas. It fires after five minutes below 14 days, including expired entries still in configuration. Check the matching slot or certificate on each serving replica, run its rotation procedure, and confirm the new expiry on the scrape. Monitor the scrape's own availability, especially when rotating its bearer token.
