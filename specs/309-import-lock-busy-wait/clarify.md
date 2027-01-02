# Clarifications

- On the plan base the reproduced `STORAGE_BUSY` came from opening SQLite during readiness, before the contender called `acquireLock`. Both SQLite readiness and lock acquisition consume the import's six-second contention budget.
- Preserve the five-second SQLite crash lease and the six-second rerun guarantee from #293. A writer already excludes any competing SQLite lease claim. Refresh its fenced leases inside the writer transaction, before allowing a contender to write. On rollback, discard the data changes and commit the fenced refresh while the same writer still excludes competing claims.
- Use short, immediate SQLite setup and claim attempts for this command. Keep the existing SQLite write timeout for an import holding its lock and keep the PostgreSQL readiness and advisory-lock flow.
