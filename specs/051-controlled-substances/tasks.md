# Tasks and acceptance mapping: #51 MA-09

- [x] T1 Read the constitution, the round 5 plan (K1 to K7, section #51) and issue #51.
- [x] T2 Write spec.md and plan.md.
- [x] T3 Write the failing tests (below), run them, and record the output (Failing-first evidence).
- [x] T4 Roster DEA fields and check digit (`lib/veterinarians.js`).
- [x] T5 `scheduleForEntry` (`lib/rx/dea.js`) and `needsPrescriberSignOff` (`lib/prescriberGate.js`); approval gate uses it and passes trusted `controlledApproval`.
- [x] T6 K1 fields (`lib/schema.js`, `lib/prescriptions.js`) and the rules module (`lib/controlledSubstances.js`).
- [x] T7 Store: replace the hard block, enforce R4, write log rows in the same transaction (`lib/store.js`).
- [x] T8 K4 table, triggers and tx methods (`lib/storage/sqliteAuthority.js`).
- [x] T9 Export route, Rx proposal refusal, roster projection (`server.js`); `ROUTE_INVENTORY` entry (`lib/httpAudit.js`).
- [x] T10 `scheduleChip` (`public/app.js`); approved string change in `public/rx.js`.
- [x] T11 Fake example registrations (`agent-home/veterinarians.json`) and runbook DEA section.
- [x] T12 Update existing tests whose expectations the story changes (`test/rx-dea.test.js`, `test/http-audit-unit.test.js`, `test/browser/ask-rx.browser.test.js`).
- [x] T13 Run every suite green; write converge.md; one local commit.

## New tests by level

| Level | File | Test | AC |
|---|---|---|---|
| Unit | `test/controlled-substances-unit.test.js` | DEA number format and check digit | AC1 |
| Unit | same | roster requires both DEA fields or neither, valid number and real date | AC1 |
| Unit | same | missing and expired registrations are refused with clear reasons | AC1 |
| Unit | same | schedule resolves from catalog reference or a whole-word manual name | AC5 |
| Unit | same | manual buprenorphine with no fdaReference needs prescriber sign-off | AC5 |
| Unit | same | DEA fields are server-set and quantity fields are in the shared schema | AC2 |
| Unit | same | per-entry problems name approval, registration and quantity | AC2, AC5 |
| Unit | same | hash chain covers prev_hash and every column, and detects edits | AC3 |
| Unit | same | export query validation | AC4 |
| Unit | same | CSV quotes every cell and neutralises formulas | AC4 |
| Integration | `test/controlled-substances-integration.test.js` | missing registration refused before and at approval, nothing saved | AC1 |
| Integration | same | expired registration refused before and at approval, nothing saved | AC1 |
| Integration | same | missing quantity or units refused, nothing saved | AC2 |
| Integration | same | direct write with no prescriber approval refused, even for a manual entry | AC5 |
| Integration | same | approved scheduled entry completed by the server, exactly one chained log row in the visit's transaction | AC2, AC3 |
| Integration | same | injected log-write failure saves nothing | AC3 |
| Integration | same | triggers block update and delete | AC3 |
| Integration | same | local development mode keeps its local approval path | AC5 |
| End-to-end | `test/controlled-substances-e2e.test.js` | manual buprenorphine needs the prescriber, not other staff (HTTP, OIDC) | AC5, AC2, AC3 |
| End-to-end | same | registration that expires before approval: 422, nothing saved | AC1 |
| End-to-end | same | admin CSV export audited, escaped, no-store, range-validated; vet and machine refused | AC4 |
| End-to-end | same | export fails closed when its audit event cannot be committed | AC4 |
| Browser | `test/browser/controlled-substances.browser.test.js` | schedule chip with quantity on prescriptions and the approval card | AC2 (K7) |

## Failing-first evidence

Run before any implementation (Node 24.20.0):

```
node --test test/controlled-substances-unit.test.js test/controlled-substances-integration.test.js test/controlled-substances-e2e.test.js
✖ e2e AC5: a manual buprenorphine entry with no fdaReference needs the prescriber, not other staff
    false !== true          (prescriberOnly was false: no sign-off for a manual scheduled entry)
✖ e2e AC1: a registration that expires before approval gets a clear 422 and nothing is saved
    {"status":"approved"}   (approved and saved with no DEA check)
✖ e2e AC4: admin CSV export is audited, escaped, no-store and range-validated; others are refused
    404 !== 200             (route did not exist)
✖ e2e AC4: export fails closed when its audit event cannot be committed
    404 !== 503
✖ test/controlled-substances-integration.test.js   ERR_MODULE_NOT_FOUND lib/controlledSubstances.js
✖ test/controlled-substances-unit.test.js          ERR_MODULE_NOT_FOUND lib/controlledSubstances.js
ℹ tests 6  ℹ pass 0  ℹ fail 6

QA_CHROME=... node --test test/browser/controlled-substances.browser.test.js
✖ Controlled substances browser: schedule chip ... (no .schedule-chip rendered; medications shown as raw JSON)
ℹ tests 1  ℹ pass 0  ℹ fail 1
```

During implementation, two test defects were fixed (not product changes): the integration row assertion omitted `event_id` from its expected object, and the browser test's title check picked the approval card's chip (first in the DOM) instead of the prescription list's.

The first full `npm test` after implementation had one failure: `AUD-016 unit` lists every disclosure route, so the new export route was added to that list. After the example roster gained a registration for Dr. Priya Nair, the #50 preflight test was updated to expect only the quantity problem.

## Review fixes (after tester commit 57cd809)

- [x] F1 Reviewed controlled-name list `agent-home/rx/dea-controlled-names.json` (48 generics, 25 brands, each with a 21 CFR 1308.12 to 1308.15 citation), matched by `scheduleForEntry`.
- [x] F2 Medication names normalised (NFKC, Cf removed, whitespace collapsed) at the store boundary; empty names refused; the log uses the normalised name.
- [x] F3 `quantityDispensed` and `quantityUnits` both or neither on every entry (schema and store).
- [x] F4 New tests: `test/controlled-substances-names.test.js` (5 unit, 1 integration).

Failing-first evidence: the tester's commit 57cd809 failed 4 of its 16 tests against eef53ec: unit AC5 (morphine and others unscheduled), unit AC5 (invisible character), unit K1 (quantity without units), and integration AC5 (zero-width space direct write saved). After the fixes, all 16 pass.
