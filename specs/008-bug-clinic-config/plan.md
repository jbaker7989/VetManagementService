# Plan #25

Follow the committed cycle2 architecture/ownership contract. First reproduce missing-config anonymous200 using retained real bound storage; fix policy guard without changing unbound local mode.

## Pinned interface (shared with #17)
- `lib/clinicBindingGuard.js`: `export async function assertClinicConfiguration({ dataStore, clinicId = null })` resolves when safe and throws `ClinicConfigurationError` otherwise. Also exports the pure `decideClinicBinding({ clinicId, binding })` and `ClinicConfigurationError`.
- `lib/store.js`: `async getClinicBinding()` returns `{ markerClinicId, authorityClinicId, bound: boolean }`; malformed or disagreeing retained identities throw a generic `StorageError` (`CLINIC_BINDING_INVALID`). It validates the marker with `lstat` BEFORE opening the SQL authority, so an unvalidated marker never triggers a legacy import, and it never writes a marker or `clinic_id`.
- Stores without `getClinicBinding`: refused when a clinic is configured or when the store can `bindClinic`; a store with no binding concept at all (test doubles) stays usable unconfigured.

## server.js (ensureClinicBinding block only, plus its import line)
`ensureClinicBinding` always runs the guard. With no configured clinic it re-checks on every use (another process may bind the volume later; cost is one `lstat` plus one metadata read). With a configured clinic the verified `bindClinic` result is cached as before. Existing callers (API middleware -> 503 `Clinic storage unavailable`; `/readyz` and `/health` -> 503 `{status:"unavailable"}`; durable audit `beforeAppend`) inherit the fail-closed result; `/livez` does not call it.

## Not in this lane
MCP stdio startup (`agent-home/mcp/server.js`) is owned by #17, which imports `assertClinicConfiguration` before `bindClinic`/reads. Until #17 integrates, the MCP path still binds only when configured.

Tests first: named new unit, actual datastore integration and normal-entry E2E. Capture expected RED before production change, then implement, focused GREEN, analyze gaps and converge. Preserve all existing OIDC and domain callers. Commit only assigned production sections and artifacts, no push or issue closure. Coordinator independently verifies focused/fullNode/Docker/browser and then marks Done before independent Claude review.
