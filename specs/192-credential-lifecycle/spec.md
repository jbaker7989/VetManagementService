# SEC-03c credential and key lifecycle

As an operator, I want every credential and key to have a rotation procedure, tooling and an expiry alert.

- **AC1.** Rotation is documented and tested for machine API tokens, the staff OIDC client secret, PostgreSQL owner/app/archive-reader roles, archive signing keys and the model provider key.
- **AC2.** Rotating the archive signing key keeps every earlier batch verifiable (key IDs in manifests).
- **AC3.** Machine tokens carry an expiry; tokens and certificates near expiry raise an alert (OBS-03).

The service accepts old and new machine credentials for the same integration during a rollout. Production startup rejects a machine record without an expiry. Expiry denies machine authentication with the existing HTTP response and a durable reason. Archive verification, reconciliation and restore use historical public keys selected by the manifest. Expiry exposition is bounded and carries no configured credential or certificate identifiers.
