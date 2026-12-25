# Converge: #137 DB-04

| Criterion | Status | Evidence |
|---|---|---|
| AC1: writes and startup never write or repair `patients.json` / `visits.json`; the legacy import and ledger stay | Met | `project()` writes only the revision projection; no-copies integration test; Docker volume test; legacy-import tests unchanged and passing |
| AC2: `npm run export -- --format json [--out <dir>]`, audited `data.exported` with counts, records unchanged | Met | e2e export test; the audit-failure test emits no files; hardening tests (default folder, refusals) |
| AC3: K3 `clinic_id` write-once, enforced by the adapter | Met | SQLite triggers; contract test "meta `clinic_id` is write-once"; raw-SQL test. #135 mirrors it for PostgreSQL |
| AC4: legacy `.clinic-id` migrates and is renamed `.clinic-id.migrated`, never deleted; a mismatch fails readiness | Met | Marker migration test; #25 binding tests updated |
| AC5: docs and Docker | Met | README, production runbook, storage-authority, `aud-001-oidc-setup.md`; `npm run test:docker` green |

## Deviations
- **Issue wording vs. K3.** The issue asks for a `clinic_binding` row. K3 (round 7 K2) binds a meta key `clinic_id`, and that contract is binding, so it is implemented as a meta key.
- **`.storage-authority` stays.** It is the cutover-loss safeguard, not a binding marker, and #137 removes only the collection copies and the clinic marker.
- **Default export folder.** The plan gives no default for `--out`. The Codex default (the current directory) could leave clinical JSON untracked in the repository root, so the default is a new folder under the git-ignored `backups/exports/`.
- **`getClinicBinding()`** still returns `markerClinicId` (now always `null`), so `lib/clinicBindingGuard.js` and its callers keep the same shape.

## Left for integration
- K3 on PostgreSQL is checked when the contract suite runs against both adapters after #135 merges.
