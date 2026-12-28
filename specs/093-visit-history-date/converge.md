# Converge #93

| Acceptance criterion | Unit | Integration | End-to-end |
| --- | --- | --- | --- |
| AC1 | `visit-history-date-unit.test.js` checks precedence, locale formatting and ID fallbacks | `visit-history-date-integration.test.js` checks the patient join, HTTP timestamp fields, and computed label | `visit-history-date.browser.test.js` checks the localized checked-in date and the undated visit ID |
| AC2 | The checked-in precedence case verifies the label input | The HTTP test verifies the checked-in timestamp the browser consumes | The Chrome test verifies the checked-in label on the patient row for staff with `auditRead` |

Both criteria passed. The Chrome case uses a timestamp shortly after midnight UTC and observed the previous calendar day in the local time zone. It also verified the ID fallback for a legacy undated visit.

- The browser reproduced the raw ID before the fix. Three unit tests and one integration test also failed before the label helper existed. [Red run](evidence/red.log)
- All five new tests passed after the change. [Green run](evidence/green.log)
- All 43 existing targeted tests, the dependency audit, and the branch whitespace check passed. [Gate commands and counts](evidence/gates.log)

The shared file change is `public/history.js`, which houses the formatter. The branch has no behaviour-digest input changes and no unresolved #93 findings.
