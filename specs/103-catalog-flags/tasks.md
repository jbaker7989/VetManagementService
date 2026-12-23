# Tasks

- [x] Read constitution, plan and issue; clarify version and roster contracts.
- [x] AC1 unit failing-first detection/config tests.
- [x] AC2 SQLite failing-first idempotency/byte identity/audit/ack tests.
- [x] AC3 HTTP failing-first mine/clinic/non-vet/machine/duplicate tests.
- [x] AC4 Chrome failing-first panel/ack/prescription badge test.
- [x] Implement owned scope; verify focused tests.
- [x] Required regression, eval replay, Rx eval replay and Chrome suites green.
- [x] Converge, diff check and one local co-authored commit.

## Failing-first evidence

- Before implementation, `node --test test/catalog-flags.test.js`: 0/6 passed;
  missing detection module/config/store methods and 404 for the absent routes.
- Before UI implementation, Chrome `test/browser/catalog-flags.browser.test.js`:
  0/1 passed; the panel/acknowledgement completion marker was absent.
- Hardening before its implementation: 9/11 passed; already-checked startup
  lacked its version-read API and malformed matching diffs were silently accepted.

## Coverage and acceptance mapping

- AC1: isolated CFR/name/trade-name matching, no fuzzy or fallback-over-reference,
  withdrawal/removed/species/Rx-only/text changes, default/config startup validation,
  deceased/old exclusions and exact 180-day boundary/invalid/future dates.
- AC2: real SQLite idempotency and restart; exact records.data bytes and visits.json
  buffer equality; one flagged event per row; triggers reject UPDATE/DELETE on both
  tables; each actor acknowledges once; injected SQL audit failures roll back flags,
  version metadata and acknowledgements atomically.
- AC3: real HTTP + SQLite + OIDC mine/other vet/unlinked roster/clinic-wide views,
  trusted actor acknowledgement, duplicate 409, non-vet 403, machine read/write 403,
  disclosure audit and startup missing/mismatched/corrected diff handling.
- AC4: real headless Chrome renders the mine panel, clinic toggle, patient/drug/
  possible/change/date/visit link, permanent prescription badge, escaped diff entry,
  and a working acknowledgement button. Existing route inventory assertion extended.

Final convergence includes 11 focused tests and one new Chrome end-to-end test.
See converge.md for required suite totals, decisions and the initial full-run fixes.

## Review follow-up: removed drug name matching

- [x] AC1 failing-first unit: prior-catalog name creates a possible removed flag;
  absent removedDrugs is tolerated and produces no name-only flag; malformed
  present fields are rejected.
- [x] AC2 failing-first SQLite: persisted name-only removed flag and audit, with
  unchanged prescription bytes.
- [x] AC4 Chrome: removed name-only prescription panel/badge/acknowledgement.
- [x] Implement matching/validation, rerun all four required suites, record evidence,
  and make a follow-up co-authored local commit on the same branch.

Follow-up failing-first evidence: `node --test test/catalog-flags.test.js` passed
12/15 and failed the new name-only unit match, malformed-field validation and real
SQLite persistence tests for the expected reasons (no flags; no validation error).
The absent-field regression test passed before and after implementation. The new
Chrome scenario first failed 0/1 at its production detection result (0 flags), then
passed with a possible removed flag rendered and acknowledged in Chrome. Focused
results after implementation: 15/15 datastore/unit/HTTP, 2/2 Chrome.
