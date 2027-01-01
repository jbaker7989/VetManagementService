# Pre-implementation analysis

The authority is bound to one clinic. Store methods must check trusted staff identity against that binding inside the same transaction as photo access. SQL still keys all blobs, attachments and links by clinic so no operation falls back to a global identifier.

Audit evidence will identify the affected patient or visit. An attachment retains its add event ID, and removal cites that event as the cause. Neither evidence payload needs a photo ID, content digest or bytes. Restore keeps existing safety snapshot and prescription guards and adds a photo integrity check before any write.

Older records and snapshots remain readable. PostgreSQL migration 013 expands the schema, and SQLite upgrades on open. Copy verification must account for all three tables, including binary columns and detached attachments.

The implemented recovery path verifies both variants against their digests, reactivates only the verified attachments, and records affected attachment IDs in the protected restore revision. Ordinary audit exports carry only the existing patient/visit target, staff attribution, audit linkage and restore counts. Visit moves and destructive revision reverts require staff to detach active photos first.

Two pre-existing defects surfaced in the photo tests. SQLite's synchronous schema lock could block a same-process writer while a second connection was starting, so schema setup now uses the existing yielding write-lock acquisition. The store's bundled backup object lacked the callbacks for restore, revert and history reads, so it now receives the normal store recovery methods.
