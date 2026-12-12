# Analyze #25

Preimplementation traceability maps issue ACs to cycle2 plan and test matrix. Worker must identify concrete API/migration/ownership conflicts before coding and update analysis. History pagination must use upper watermark; bound-volume guard cannot depend on presence of environment clinic; tool outcomes must capture actual scope before disclosure. Remaining gates are tests, implementation, independent integration and review.

## Source analysis (before code)
- Root cause: `server.js` `ensureClinicBinding` returned `Promise.resolve()` when `identity.clinicId` was null, so neither the marker nor SQL `clinic_id` was consulted. `store.checkReady` only compared SQL against the marker when SQL was set, so a consistent `north/north` pair passed readiness with no configured clinic.
- Every protected HTTP path already funnels through `ensureClinicBinding` (API middleware, readiness, `httpAudit.beforeAppend`), so one guard call there closes HTTP, including machine-credential requests.
- Migration risk: the SQL authority imports legacy JSON on first open. `getClinicBinding` validates the marker first and throws before opening on a malformed marker. A valid marker with no database still allows the import; it is attributed to the `storage-migration` system actor with the marker's clinic, never to an anonymous actor, and the guard then refuses service.
- Half-written binding: `bindClinic` writes the marker then SQL. A crash in between leaves marker-only; the same configured clinic completes it, an absent config is refused. A deleted marker with SQL `north` is likewise refused without config, and repaired by `bindClinic` under `north`.
- Compatibility: test doubles in `network-boundary.test.js`/`http-audit-unit.test.js` have no binding methods; they remain usable unconfigured. No existing test expected anonymous access to a bound volume, so no expectation changed (`storage-e2e` 15-D binds after start but makes no later HTTP call).
- Interface gap: none; the pinned interface was implemented unchanged. Server import line for the guard sits outside the ensureClinicBinding block (necessary for the call); flagged for integration.
