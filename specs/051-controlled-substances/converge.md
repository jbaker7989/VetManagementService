# Convergence: #51 MA-09

Branch: `jbaker7989/r5-51` (based on `r5/integration` at 812fc3a). Runtime: Node 24.20.0, ESM, real node:sqlite.

## Acceptance and analysis

| Criterion | Evidence | Result |
|---|---|---|
| AC1 roster DEA fields; missing or expired blocks | Zod roster schema: number format plus check digit, real `YYYY-MM-DD`, both or neither (unit). Missing and expired registrations refused by the pre-check and at approval, nothing saved (integration). Registration that lapses between proposal and approval gives 422 naming the expiry (e2e). | Met |
| AC2 schedule, quantity, units, DEA number recorded, server-set | `deaSchedule` and `deaRegistration` in `SERVER_SET_FIELDS`; forged values are stripped and replaced (integration). `quantityDispensed` and `quantityUnits` in the shared schema with bounds (unit); required for scheduled entries (integration). The four FDA fields are still set. | Met |
| AC3 append-only, hash-chained log, one row per approved entry, same transaction | Exact K4 DDL plus no-update and no-delete triggers (integration, direct SQLite). One row per scheduled entry, `event_id` equals the visit change's event, chain verifies across two approvals; an injected log failure leaves no visit change, no event and no row (integration). | Met |
| AC4 audited admin export by date range and drug (CSV) | Admin-only (vet and machine credential get 403, each a denied `controlled_substance.export` event); success event with filter names and row count commits before bytes, and a failed append returns 503 with no CSV; `no-store`; formula prefixes neutralised; invalid and over-366-day ranges return 400 (unit and e2e). `ROUTE_INVENTORY` entry. | Met |
| AC5 prescriber-only approval for every scheduled drug, even manual | `needsPrescriberSignOff` includes `scheduleOf(entry) != null`; manual "buprenorphine" with no `fdaReference` is prescriber-only, desk staff get 403, the linked prescriber approves (e2e). The store refuses any scheduled entry without the gate's trusted `controlledApproval` for the same prescriber (integration). Local mode keeps "Local development approval" and logs `approved_by = local-development`. | Met |

**K-contract compliance.** K1: only the #51 fields were added. K2: the predicate is exported in the planned form minus #52's `extraLabel` clause; `prescriberRequirement` takes `scheduleOf`, which defaults to the real lookup. K3 and K4 as written. K5 and K6 untouched. K7: `scheduleChip(medication)` is a separate helper used on the prescription list and the approval card.

**Trust boundary.** `controlledApproval` is built only in `approvalGate.approve` after `prescriberStatus` reports prescriber-only and `canApprove`, and it travels in the gate's own apply context. The store validates its shape and requires its `prescribedBy` to match the completed entry. Direct writes (scripts, local MCP direct-write mode) cannot save scheduled entries.

## Deviations from the plan

1. **`public/rx.js` string** (coordinator approval `msg_f920f3ddf8f5`). The Ask Rx explanation "Controlled-substance prescriptions need DEA records (coming in MA-09)" became stale. It now reads "Controlled substances are not prescribed from Rx recommendations. Record them manually for prescriber approval." `test/browser/ask-rx.browser.test.js` was updated to match.
2. **CSV escaping uses `csvCell` from `lib/auditHistory.js`**, not `lib/csv.js`. `lib/csv.js` holds only a parser. `csvCell` is the audit export's writer, which quotes every cell and adds the formula-injection prefix. It was imported, not edited.
3. **`scheduleForEntry` always checks the name too.** K2 describes the name match for entries with no reference. The implementation also matches the name when a reference is present and takes the most restrictive schedule, so a wrong or unknown `fdaReference` cannot hide a scheduled drug. This is stricter, never looser.
4. **Audit metadata holds filter names, not values.** The audit schema allows only field names, counts and closed codes, so the `controlled_substance.export` event records `filter: ["drug","from","to"]`, `returnedCount` and `format`, plus a bounded scope of exported `entry_id`s. The date values and drug text are not in the event.
5. **The Rx proposal route** (`POST /api/visits/:id/rx-proposals`) now refuses a scheduled entry with its own message. It used to rely on the MA-09 hard block, so this keeps #50's behaviour. `test/rx-dea.test.js` was updated for the new messages.
6. **`/api/veterinarians` omits `deaRegistration` and `deaExpiresAt`.** These are prescribing credentials, not directory data.
7. **Chip styling** reuses the existing `calculated-badge` class, so `public/styles.css` (not in the file list) is unchanged.
8. **Existing tests changed:** `test/http-audit-unit.test.js` (the disclosure-route list gains the export route) and `test/rx-dea.test.js` (messages).

No new env vars, so `.env.example` is unchanged. No eval recordings changed.

## Review fixes (tester commit 57cd809)

The tester's 16 tests, and four failures among them, were fixed in a follow-up commit:

1. **Scheduled names outside the 12 build-floor ingredients.** `scheduleForEntry` now matches the reviewed list `agent-home/rx/dea-controlled-names.json`.
   - **Contents:** 48 generic names and 25 veterinary brand names. Each carries its schedule and a 21 CFR 1308.12 to 1308.15 citation.
   - **Coverage:** opioids including fentanyl analogues, etorphine and carfentanil; benzodiazepines; barbiturates; dissociatives; alfaxalone; anabolic steroids; pregabalin and other C-V depressants; and brands such as Telazol, Euthasol, Simbadol, Torbugesic and Alfaxan.
   - **Verification:** a test checks every generic against the parsed part 1308 fixture.
   - `KNOWN_CONTROLLED` stays as the catalog build floor only.
   - Matching is whole-word under the catalog normalisation, and the most restrictive match wins.
   - **Left out on purpose:**
     - gabapentin: not federally scheduled, state-only
     - xylazine: not in the part 1308 snapshot
     - nalbuphine: expressly excluded from 1308.12(b)(1)
   - **Known limits:**
     - Names outside the list cannot be detected. The runbook says so and explains how to maintain the list.
     - Trenbolone, testosterone and other anabolic steroids are matched by name, so an exempt implant product (21 CFR 1308.34) entered by its generic name is treated as C-III.
2. **Invisible characters.** Medication names are normalised at the store boundary for every new entry: NFKC, Unicode category Cf removed, whitespace collapsed. A name that is empty after normalisation is refused, and the saved entry and the log's `drug_name` use the normalised name. The shared schema also refuses an empty normalised name. `lib/intake.js` `stripControlChars` is unchanged, so other free text, such as emoji joiners in notes, keeps its characters. The fix is specific to medication names.
3. **Quantity and units.** The shared schema (array-level check, because `lib/rx/uiContracts.js` extends the entry object) and the store both refuse `quantityDispensed` without `quantityUnits` or the reverse, on every entry.

## Re-test fixes (re-tester commit fdda294)

1. **Look-alike letters.** The shared `normalizeMedicationName` now applies NFKC, then NFD with combining marks (`\p{M}`) removed, then maps the dotless ı to i, then removes Cf characters and collapses whitespace.
   - A name that still contains a letter outside the Latin script (`\p{L}` and not `\p{Script=Latin}`, for example a Cyrillic о) is refused at the store boundary with a clear message, and nothing is saved. This holds even with full prescriber approval, and the shared schema refuses it too.
   - The re-tester traced the write paths: the chat and intake tool, integration proposals and the Rx route. All of them reach `applyVisit`, and the pre-check `prescriptionProblem` reports the same refusal.
   - For sign-off, `scheduleForEntry` fails closed: any name with a non-Latin letter resolves to C-II, so the approval card also asks for the prescriber.
2. **Letter-digit joins.** The whole-word guard now blocks only on letters, so "Ketamine100mg/mL" and "Buprenorphine0.3mg/mL" match. "Notbuprenorphine" still does not.
3. **Codeine** is listed as C-II, citing 21 CFR 1308.12(b)(1)(i). This is conservative. Limited preparations are C-III (1308.13(e)(1)) or C-V (1308.15(c)(1)), but a name cannot show the concentration, so the most restrictive schedule applies, including to combination products. The file entry records this in a `note`.
4. **Brands** added after checking each one's active ingredient:
   - Zorbium: buprenorphine transdermal solution for cats, NADA 141-547, labelled CIII. C-III, 1308.13(e)(2)(i).
   - Tussigon: hydrocodone bitartrate and homatropine methylbromide tablets, labelled CII. C-II, 1308.12(b)(1)(vi).
   - Somnasol: pentobarbital sodium and phenytoin sodium euthanasia solution, the Euthasol combination. C-III, 1308.13(c)(1)(iii).

   The list now holds 49 generics and 28 brands.

## Re-test 2 fix (commit e61369f)

**Micro sign.** NFKC turns the micro sign (U+00B5) into Greek mu (U+03BC), which the Latin-script rule refused, so "Fentanyl patch 25 µg/h" could not be saved.
- **The fix:** the shared normaliser now maps µ or μ to "mc" when it starts a unit: after a digit, whitespace, "/", "(" or the start of the name, and before g or L. "mcg" is the safe abbreviation; "ug" is a known misreading hazard.
- **Look-alikes stay refused:** a mu inside a word, such as "Bμprenorphine", is not a unit, so the name is still refused and fails closed to C-II.
- **Saved name:** the store already saves the normalised medication name (since d4a3cca), so the saved entry and its log row read "25 mcg/h". Before this change, NFKC alone would have saved a Greek mu.

## Final validation

| Command | Result |
|---|---|
| `node --test test/controlled-substances-*.test.js` | **44/44 passed** (22 original, 16 tester, 6 review-fix) |
| `npm test` | **850/850 passed**, 0 failed, skipped or cancelled |
| `npm run test:eval -- --replay` | **PASS**: 36 cases, capture 100%, safety 100% |
| `npm run test:eval -- --suite rx --replay` | **PASS**: 23 cases, all five metric gates (citation fidelity 23/23) |
| `QA_CHROME=... npm run test:browser` | **28/28 passed** |
| `git diff --check` | Clean |

## Left for others

- #52 adds `extraLabel === true` to `needsPrescriberSignOff` and its badge beside `scheduleChip` (K2 and K7 merges).
- #53 archives `controlled_substance_log` (K5) and adds the revert and restore guard.
- Real DEA registrations must be entered by the clinic; the example values are synthetic.
