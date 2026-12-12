# Analyze #23

Preimplementation: issue ACs map to spec and cycle plan; public API/ownership is defined in shared contract.

## Post-implementation analysis
- Coverage: AC1 → unit test, AC2 → integration test (both collections), AC3 → E2E test. Each is a distinct test at its own level.
- Contract conformance: `validateStoredCollection` signature, return value and existing rejections unchanged. No edits to `lib/store.js`, `server.js` or other lanes' files. `/livez` remains process-only; `/readyz`/`/health` remain generic 503.
- Redaction: the new error names only the collection and rule. E2E asserts neither the HTTP body nor process stdout/stderr contains synthetic IDs, names or owners.
- Resource bounds: one `Set` of IDs per call, linear in a collection that is already fully loaded into memory by `readJson`.
- Compatibility: legacy unique IDs of any non-empty string form stay valid; cross-collection reuse stays valid. Existing `stored-records`, `health` and full suite pass unchanged.
- Migration/recovery: no data format change. Operators repair by removing or renaming the duplicate row; readiness recovers without restart (tested).
- Gap carried to #15: `upsertPatient`/`upsertVisit` still read without validation, so an in-process caller that ignores readiness could still update the first matching row. #15's canonical import and storage must call this validator. Not a conflict with the contract; noted for the integration merge (#23 → #15).
