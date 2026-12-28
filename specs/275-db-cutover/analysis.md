# Analysis and checklist

- Reuse PostgreSQL 16 client tools inside the database container. Preserve the existing owner, ACLs and application role on restore.
- Both failure after migration and failure before migration need actionable guidance. Check the applied ledger instead of relying on the migrator command's exit code.
- A proxy restart must preserve maintenance. Keep operator output fixed and never print Compose variables, connection URLs or clinical data.
