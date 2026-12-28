# Clarifications

- The coordinator approved the single-release HA-06 bootstrap via cutover. Pre-bridge replicas require the exact migration ledger.
- The managed replica topology uses the bundled PostgreSQL 16 service. Take a restricted logical backup of the `vetscribe` schema while all replicas are stopped.
- Keep the existing nginx pool membership and persist maintenance until every intended replica is ready. Fix forward under maintenance or restore the prior schema and start the old image.
