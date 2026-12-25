# Implementation plan

Use Node 24 ESM and the existing node:sqlite adapter. Preserve SQL and domain decisions. Make transaction methods async, await all port callers and lease handles, and use AsyncLocalStorage to detect re-entry into the existing per-connection promise mutex. Scope transaction handles to their callback lifetime. Keep migration and readiness projection within the opening queue slot.

The adapter-neutral contract accepts a fixture factory with authority and append-only mutation probes. SQLite-specific fixture setup and direct SQL rejection probes live in its factory. A root test entry registers contracts under npm test. Unit tests check the declared operation inventory; integration contracts exercise actual SQLite transactions; a system-entry end-to-end test exercises store idempotency and lease fencing.

## Checklist / analyze

- All port operations are listed and exercised, including previously undocumented deleteRecord, maxRevisionSeq and controlled-substance methods.
- No route, environment variable, schema, prompt, UI or domain rule changes.
- Lease operations become async at the existing public store transaction boundary, requiring approved consumer conversions.
- Required tests: npm test, both recorded replay suites, archive; browser is conditional on UI changes (none).
