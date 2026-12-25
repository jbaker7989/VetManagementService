# #137 DB-04: No more JSON copies or marker files

## Requirements and acceptance criteria

- AC1 Patient and visit writes and startup never rewrite or repair collection JSON copies. The validated one-time legacy import and ledger remain.
- AC2 `npm run export -- --format json [--out <dir>]` exports a consistent authority snapshot to patients.json and visits.json on demand, with a data.exported audit event containing counts. Records are unchanged. Without `--out` the files go to a new git-ignored `<data-dir>/backups/exports/<time>/` folder. The export refuses a data directory with no database (it never creates one or runs the legacy import) and an `--out` equal to the data directory.
- AC3 K3 (round 8; round 7 K2): meta.clinic_id is write-once, enforced by the adapter. Same-value writes are no-ops; a different value is rejected.
- AC4 First access migrates a valid legacy .clinic-id into meta and renames the original to .clinic-id.migrated. Mismatches or malformed markers fail readiness. Missing/mismatched configuration cannot serve a bound database.
- AC5 Documentation and Docker expectations describe database binding and explicit exports; required regressions pass.

## Clarify

The K3 contract (round 7 K2) refines the issue's older clinic_binding-row wording: use meta key clinic_id. Keep .storage-authority (the cutover-loss safeguard) and revision JSONL projection; the story removes collection JSON copies and the clinic binding marker only. No UI, routes, prompts or new environment variables.

## Scenarios

A mutation on a fresh volume creates no collection JSON. Existing legacy source bytes remain unchanged after mutation and restart. Export reads both collections in one transaction, writes both files and then commits count-only `data.exported` success evidence (a failed write removes partial files, commits a `failure` event with a closed reason code and exits non-zero; a failed success commit removes the files), and preserves clinic attribution. A legacy marker is retained by rename; a copied mismatching marker fails closed. SQL cannot change or delete a retained binding.
