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
