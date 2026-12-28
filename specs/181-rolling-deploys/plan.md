# Implementation plan

1. Extend the shutdown lifecycle to open a bounded HTTP drain window, refuse new application work, and keep the existing scheduler, approval and storage cleanup order.
2. Add a standalone PostgreSQL replica Compose project with one migrator and nginx. Reuse the existing proxy config for TLS, headers, affinity and retry semantics. Place the routing control listener on proxy loopback.
3. Implement one locked rollout path for rotation, manual removal and scale-up. Detach before stop and gate admission on readiness. Abort before changing any further replica if a stage fails.
4. Drive signed-in TLS traffic through the same published endpoint during deploy and rollback. Verify the container lifecycle and request outcomes across replicas.
5. Document setup, scaling, draining, rollback, and how staff sessions and active turns behave. Run the named validation gates.
