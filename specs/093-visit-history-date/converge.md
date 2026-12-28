# Converge #93

| Acceptance criterion | Unit | Integration | End-to-end |
| --- | --- | --- | --- |
| AC1 | `visit-history-date-unit.test.js` checks precedence, locale formatting and ID fallbacks | `visit-history-date-integration.test.js` checks the patient join, HTTP timestamp fields, and computed label | `visit-history-date.browser.test.js` checks the localized checked-in date and the undated visit ID |
| AC2 | The checked-in precedence case verifies the label input | The HTTP test verifies the checked-in timestamp the browser consumes | The Chrome test verifies the checked-in label on the patient row for staff with `auditRead` |

Validation is pending. The red, green, and gate results will be recorded in `evidence/`.
