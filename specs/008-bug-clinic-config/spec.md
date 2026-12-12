# #25 Preserve authentication on retained bound volumes

Issue https://github.com/jbaker7989/VetManagementService/issues/25

- AC1: Missing or mismatched clinic configuration cannot serve protected data from bound volume anonymously.
- AC2: Readiness and normal protected entries fail generic503 while liveness remains available; correct OIDC/machine access succeeds.
- AC3: Unbound local mode remains usable; marker and canonical authority binding are both checked after reopen.

Normative acceptance, interfaces, error paths, concurrency/retry, migration/rollback, resource/redaction limits, observability and required test matrix: docs/product/02-planning-and-alignment/cycle-2-audit-development-plan.md. Read constitution first.

## Defect (reproduced)
A volume bound to clinic `north` (marker `.clinic-id` plus SQL `meta.clinic_id`) served by a process started without `VET_CLINIC_ID` returned `GET /api/patients` 200 with protected records and `/readyz` 200, because `ensureClinicBinding` returned early when no clinic was configured. Evidence: `three-cycle-evidence/cycle1-claude-review-r4-unbound-server-reproduction.log`, and the new RED log `three-cycle-evidence/cycle2-bug25-red.log`.

## Decision rule (lib/clinicBindingGuard.js `decideClinicBinding`)
| Retained binding (marker, SQL) | Configured clinic | Result |
|---|---|---|
| none, none | none | allowed (local anonymous) |
| none, none | X | allowed; server then binds to X |
| X and/or X (other absent) | X | allowed; a half-written binding is completed by `bindClinic` |
| any present | none | refused |
| any present ≠ configured | Y | refused |
| marker ≠ SQL | any | refused |
| malformed marker (not a regular file, symlink, empty, bad identifier) or malformed SQL identity | any | refused |

Refusal is `ClinicConfigurationError` (`code: CLINIC_CONFIGURATION_UNAVAILABLE`, `status: 503`, message `Clinic storage unavailable`); it never names either clinic, a path or a storage detail.
