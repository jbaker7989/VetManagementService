# Converge / handoff for #30

Branch: `feat/30-audit-history-view`, based on main commit `3f22f14`.
Runtime: Node `v24.20.0`; existing node_modules present, so npm ci was not needed.

## Decisions
Admin staff only, matching auditPermission; no DVM policy change. Display exactly projectEvent, including agent/workflow fields in expandable redacted details. Existing audit history/export handlers are unchanged. Per the supplied plan's explicit exception, preserve and label oldest-first API sequence order.

## Acceptance criteria
| Issue criterion | Status | Evidence |
| --- | --- | --- |
| Patient/visit entry, time/actor/action/record, newest first | **Not fully met literally:** entry points and columns met; order is oldest first under the explicit plan exception | `Chromium admin opens patient and closed-visit history…`; HTTP integration asserts ascending sequence; UI labels oldest first |
| Date/actor/action/record filters and 100-row paging | Met | `history query converts local dates to UTC…`; browser admin flow filters all six fields and loads 100 + 2 rows |
| Authorized OIDC staff only, own clinic, audited denials | Met | `/api/me` admin/veterinarian/local/anonymous/machine matrix; HTTP integration seeds copied south rows and rejects foreign cursor; browser unauthorized staff test verifies durable denial; browser admin flow refuses clinic selector and returns no foreign-record events |
| Viewing history is a sensitive read | Met | HTTP integration and browser assert stored audit_history_read events; existing #19 end-to-end test verifies scope and self-audit outside snapshot |
| Existing SEC-002 redaction only | Met | HTTP fixture puts private revision/contact values on source events and verifies omission; unit and browser escaping tests; existing audit-history integration/projection tests |
| CSV/JSON export uses #19 checks | Met | Browser admin flow downloads both formats using real routes and checks clinic/count/content and persisted audit_history_export events; unauthorized API export and export-limit checks remain in existing #19 tests |
| Browser viewing/filtering/paging/clinic/role denial | Met | Three new browser tests, with real OIDC sessions and SQLite APIs through a same-origin test relay; explicit forbidden tenant selector and foreign-record empty search; role denial audited |

## TDD and validation
Before implementation, HTTP tests produced 1 pass / 3 failures: /api/me was absent (404); the local test initially omitted Origin and was corrected to use the existing app.fetch helper. Unit/static tests failed because history.js and panel wiring were absent. The added static regex test caught no regressions; existing static checks remained intact. The first full suite caught the missing route inventory entry and conservative static parsing of a safe textContent template; both were fixed without weakening assertions. The pre-existing browser fixture now serves the additional imported history module, with all assertions retained.

Final command summaries are committed beside this document:
- `npm test`: 298 passed, 0 failed, 0 skipped.
- `QA_CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npm run test:browser`: 13 passed, 0 failed, 0 skipped.
- `npm run test:docker`: 19 passed, 0 failed, 0 skipped.
- `node --test test/audit-history-view*.test.js`: 7 passed, 0 failed.
- `git diff --check`: clean.

## Limitations / out-of-scope findings
No new out-of-scope bugs found. The literal newest-first issue wording differs from the required plan; reproducing it is opening any record with multiple events (UI explicitly says oldest first). Enabling newest-first requires an API policy/order change or a different client strategy and is intentionally left to the coordinator.

An existing npm test diagnostic says the deploy script configured-case assertion is not executed on this host's Bash 3 because it uses Bash 4 lowercase expansion. Reproduce with npm test on macOS Bash 3; the suite still reports 0 skipped and 0 failures. The Docker deployment tests exercise the supported container environment separately.

No push, PR, or GitHub issue edits performed.

## Files changed
- Server: `server.js`, `lib/httpAudit.js` (inventory entry only).
- UI: `public/app.js`, `public/history.js`, `public/index.html`, `public/styles.css`.
- New tests: `test/audit-history-view.test.js`, `test/audit-history-view-unit.test.js`, `test/audit-history-view-wiring.test.js`, `test/browser/audit-history.browser.test.js`.
- Browser fixture update: `test/browser/network.browser.test.js` serves the new module without changing assertions.
- Documentation: `docs/security/aud-016-http-route-inventory.md` and this feature's `specs/012-audit-history-view/` artifacts and test-output excerpts.
