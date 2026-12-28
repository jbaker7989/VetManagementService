# HA-06 / #182

- **AC1.** Migrations follow expand-and-contract; a destructive change waits for a later release.
- **AC2.** CI runs the previous release's test suite against the new schema and fails on incompatibility.
- **AC3.** The migration runner records which app versions a schema supports.
