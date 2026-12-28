# Clarifications

- The file recorder observes JavaScript filesystem mutations through Node. Each row contains the operation and its requested and resolved target paths. A successful rename records both endpoints. Operations that may partially write can appear even if the filesystem later refuses them.
- OS temp aliases are accepted. The checker uses the resolved target captured at call time so an allowed directory cannot grant permission to a write through a symlink elsewhere. PostgreSQL's data-directory restriction takes precedence over the temp allowance.
- PostgreSQL coverage uses a fresh database and requires TLS for the configured clinic identity. The test fails on writes inside the server data directory. A final directory check also covers files still present from native code.
- A replay is served by the existing deterministic loopback model fixture. The server uses its ordinary tools, approval gates and storage. Staff sign-in uses the loopback OIDC fixture over TLS.
- PostgreSQL archive locks are held by a database connection. A competing connection must see the lock until release or disconnect. Operational leases stored as rows must survive a connection reopen.
- The inventory includes the shared pending-intakes table used by structured uploads, persisted integration outcomes, and the roster and catalog flags. The Map/Set check covers module-scoped allocations and the long-lived state factories under review. Reviewed transient handles and static lookup tables have named entries.
