# Implementation plan

1. Add tests for filesystem API coverage, the path policy, real child process propagation, the normal HTTP session, the Map/Set scanner and the durable state inventory.
2. Install a Node preload to record write targets across filesystem APIs and child Node processes. Run the full suite under the preload from a dedicated npm script and use that script in CI.
3. Use the real server and isolated test providers for SQLite and optional PostgreSQL. Observe shutdown snapshots and verify durable staff state, clinical records and pending work across restart.
4. Check the durable inventory over both storage adapters, using the existing authority fixtures. Keep the Map/Set review checked into test tooling.
5. Run the round gates and link the red, green and gate evidence from convergence.
