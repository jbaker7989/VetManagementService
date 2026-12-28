# Implementation plan for #192

1. Validate and stage machine records in requestGuard and production startup. Share the app clock between expiry enforcement and exposition, and allow the closed audit reason.
2. Add keyed public verification for all archive readers. Load and validate configured public PEMs, and check the active private key against its configured public key before writing. Keep existing manifests and pending batch bytes unchanged.
3. Add the closed-label expiry gauge to the authenticated scrape. Reuse the OBS-03 certificate parser and alert conventions.
4. Document the rollout, verification and rollback for the five credential families. Exercise units, real SQLite/PG/I/O integration, the server and archive CLI, and promtool. Run the round gates with synthetic data.
