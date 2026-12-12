# Implementation plan #23

Read constitution and shared contract before implementation. Ownership: `lib/storedRecords.js`, new
`test/duplicate-identifiers.test.js`, this spec folder and `three-cycle-evidence/cycle1-bug23-*.log`. No other production file changes.

## Design
`validateStoredCollection(collection, records)` keeps its signature and return value. While iterating, after per-record
validation, it tracks seen `record.id` values in a per-call `Set` (safe for `__proto__`-like strings) and throws
`Invalid <collection> collection: duplicate record identifier` on the first repeat. Each call covers one collection, so
cross-collection reuse is never compared. All existing callers (`store.checkReady`, and future #15 import) inherit the rule.

## Why this boundary
`checkReady` already runs the validator for both collections, and `/health` + `/readyz` already map any `checkReady` rejection to
generic 503 while `/livez` stays process-only. Fixing the validator therefore fixes readiness without touching #15/#16 files, and
remains the input validation for #15's canonical import (tests seed legacy JSON and use public store methods/HTTP only, so they
stay valid when storage authority moves to the DB).

## Steps
1. Map ACs to three new tests at unit, integration and E2E level (tasks.md).
2. Write the tests, run expected RED, save `cycle1-bug23-red.log`.
3. Implement the validator change.
4. Run focused GREEN, full `npm test` and `npm run test:docker`; save `cycle1-bug23-green.log`.
5. Update checklist, analysis and converge; commit, no push or issue closure.

## Rollback
Revert the single validator change; no data format or migration is introduced.
