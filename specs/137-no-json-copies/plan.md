# Implementation plan

Remove only the two collection writes from the existing revision projection. Preserve JSON import, backups and revision projection behavior. Move binding reads and writes to meta, with validated legacy marker migration before serving data. Enforce immutability with SQLite meta triggers and add the shared adapter contract for PostgreSQL's parallel implementation.

Add an admin export CLI using the store's consistent readState boundary, existing audit validation and restrictive JSON file writes. Accept existing VET_DATA_DIR plus --data-dir for operator/test use; default output is a new git-ignored `<data-dir>/backups/exports/<time>/` folder (round 8 review: the current directory could leave clinical JSON in the repository root). Refuse a missing database and an output equal to the data directory. Require --format json. Keep operator diagnostics free of clinical data.

## Checklist / analyze

- Scope matches #137's file list; no shared K1/K3/K4 changes.
- Unit: isolated CLI option validation (AC2).
- Integration: shared write-once adapter contract, marker migration and mismatch, no-copy writes/restart (AC1, AC3, AC4).
- End-to-end: spawned npm export creates correct files and count-only audit event without changing records (AC2).
- Run npm test, both replay suites, archive and Docker. Browser is unnecessary because UI is unchanged.

## Round 8 review of the Codex partial work (Claude)

Kept after review against #137, the round 7 #137 section and round 8 K3:
- `lib/store.js`: collection writes removed from `project()`; `changes.jsonl` revision projection kept. The binding is read from meta; a legacy marker is validated, committed to meta under the write lock, then renamed `.clinic-id.migrated`. In-transaction callers pass `t`, so no `authority.write` is nested.
- `lib/storage/sqliteAuthority.js`: four meta triggers (no update to a new value or key, same-value update ignored, no delete, no replacing insert). The schema runs on every open, so existing databases gain the triggers.
- The contract test, Docker test and doc updates.

Changed:
- `scripts/export.js`: the safer default output, refusing `--out` equal to the data directory, and refusing a data directory with no database.
- Docs: the default output, and the README `VET_DATA_DIR` row no longer says "clinic-marker".
