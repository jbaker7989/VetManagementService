# HA-06 clarification

- At `r20/plan` (`702a9a6`), PostgreSQL readiness requires an exact match between the sorted applied rows and the SQL files shipped by the image, including the row count, names, and checksums. A database with one additional migration produces a checksum mismatch. `/readyz` rechecks this on every probe and reports an unavailable database. A previously verified process can keep using its cached authority verification for reads and writes, but a fresh process cannot become ready.
- The coordinator approved a single release bootstrapped via #275 cutover. Only the pre-bridge readiness mismatch for the exact valid bootstrap suffix may be waived in CI. The previous release still exercises the expanded physical schema. A code marker turns the exception off for later releases.
- App versions use the image's package SemVer. Older ledger rows get a compatibility floor of 1.0.0 and retain an unknown applying version. Migration 009 leaves 008 available for #56.
