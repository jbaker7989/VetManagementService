# Implementation plan

PR #355 merged the #221 ADR at `30d490ad23ebb76d91bc71132772c2657aadb142`. The implementation branch includes `ad3a8481917a2b5ec0d4833337194bbd7e4197bd`, which also includes unrelated #317 changes already on `main`. The #133 foundation provides clinic binding, SQLite and PostgreSQL transactions, audit events, snapshot recovery, additive migration compatibility, copy checksums and the storage guard.

Add clinic-plus-digest immutable blobs, immutable attachment provenance and a clinic-scoped active link. Use existing authority ports and event transactions. Validate normalized inputs and check conflicting media metadata when reusing a hash. Keep detached content for old snapshots and retention.

Read active links and clinical records in the same consistent transaction. Retained immutable content keeps those references valid while the scheduled snapshot row is written. Restore checks provenance, record relationships and SHA-256 before committing link changes, records and recovery evidence. The SQLite-to-PostgreSQL registry copies the new rows in dependency order.

Run the mapped story tests and full guard on a disposable PostgreSQL 16 fixture with SQLite covered by the same run.
