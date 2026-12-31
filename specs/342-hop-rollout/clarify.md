# speckit.clarify

Reviewed the live acceptance criteria, the constitution and the #342 remediation plan.

- AC1. Use a reader-first rollout for PostgreSQL. The bridge accepts legacy and hop rows but the PostgreSQL writer can create hop rows only after explicit database activation. The release operator provisions new login identities for every serving app and archive reader. The authority verifies the login boundary and checks established sessions before recording the higher floor.
- AC2. The prior supported reader after activation is the immutable reader-capable bridge. The unmodified prior app is included before activation and is denied afterward, both on its old credentials and at startup with bridge credentials. Verify with independent prior and current processes against one authority per ordering.
- AC3. Keep migration files through 010 byte-identical and preserve both hash formats and archive projections. The ledger allows the new migration's initial and explicitly activated floor. Roll back to the bridge on the live schema. Rollback to the legacy image requires a coordinated restore from before activation and recovery of intervening writes.
- AC4. Use the production activation command with real PostgreSQL role admission and open sessions. Verify overlap, incomplete drain, activation and rollback. Exercise the normal worker and authenticated admin message viewer using synthetic inputs.
