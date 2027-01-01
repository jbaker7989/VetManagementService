# Specification analysis

The rename publishes the directory to history discovery before the database transaction. Removal needs a second parent sync on all paths that discard that published copy. The store can discard a copy after rollback only if it reads provenance successfully and the ledger names a different copy or no copy. A competing import can win after the initial read, leaving the losing attempt with cleanup work even though the ledger already has the source.

The CLI should render a fixed warning as a separate field or line alongside the primary outcome. Tests can verify signal and operation order with injected faults, then inspect real directory and database state across a new process. The same retention code serves SQLite and PostgreSQL.
