# Spec: #51 MA-09 controlled-substance prescription records and log

**Issue:** jbaker7989/VetManagementService#51 · **Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-5.md` (section "#51", contracts K1 to K4 and K7)

## Story
As a veterinarian, I want controlled-drug prescriptions to carry my DEA registration and go into a controlled-substance log, so the clinic meets DEA record-keeping rules.

## Acceptance criteria (from the issue)
- **AC1** Roster entries carry `deaRegistration` (format-checked) and `deaExpiresAt`. An expired or missing registration blocks prescribing a scheduled drug, with a clear message.
- **AC2** Scheduled prescriptions also record schedule, quantity dispensed, units and the DEA number, all server-set where possible, in addition to the four FDA fields.
- **AC3** A `controlled_substance_log` table (append-only, hash-chained like `agent_messages`) gets one row per approved scheduled prescription in the same transaction.
- **AC4** An admin export by date range and drug (CSV) is audited.
- **AC5** Prescriber-only approval (MA-06) is mandatory for every scheduled drug, even when entered manually.

## Requirements
- **R1 (K3)** Roster rows may carry `deaRegistration` (`^[A-Z]{2}\d{7}$` with a valid DEA check digit) and `deaExpiresAt` (a real `YYYY-MM-DD` date). Both or neither. A malformed value is a roster error (fails closed). `/api/veterinarians` never discloses either field.
- **R2 (K2)** `scheduleForEntry(entry, { catalog })` in `lib/rx/dea.js` resolves a medication's DEA schedule from the catalog section named by `fdaReference`, or by a whole-word match of `entry.name` against `KNOWN_CONTROLLED`. `needsPrescriberSignOff(entry, { scheduleOf })` in `lib/prescriberGate.js` is true for any `fdaReference` entry and any scheduled entry, and both the queue status and the approve check use it.
- **R3 (K1)** `MedicationEntry` gains caller fields `quantityDispensed` (number, > 0, at most 10000) and `quantityUnits` (`tablets`, `capsules`, `mL`, `mg`, `g`, `patches`, `units`). `deaSchedule` and `deaRegistration` join `SERVER_SET_FIELDS`, so a caller can never supply them.
- **R4** A new scheduled entry is saved only when (a) the change came through an approval whose prescriber status was prescriber-only, for the same prescriber; (b) that prescriber has a DEA registration that has not expired on the prescribing date (UTC); (c) quantity and units are present and valid. Otherwise the change is refused with nothing saved, and the message names each missing item. The pre-approval check (`prescriptionProblem`) reports (b) and (c) before a proposal exists.
- **R5** The server sets `deaSchedule` (`II` to `V`) and `deaRegistration` on each saved scheduled entry.
- **R6 (K4)** `controlled_substance_log` uses the exact K4 DDL with no-update and no-delete triggers. One row per scheduled entry in an approved change is written in the same transaction as the visit write; a log-write failure saves nothing. `hash = sha256(prev_hash + stableStringify(row without seq and hash))`, genesis `prev_hash` is 64 zeros, and `approved_by` is the reviewing staff ID.
- **R7** `GET /api/controlled-substances/export?from=YYYY-MM-DD&to=YYYY-MM-DD[&drug=<name>]` is clinic-admin only (the audit-export staff check, no machine clients), sends `Cache-Control: no-store`, validates filters (both dates required, real dates, `from <= to`, at most 366 days, `drug` 1 to 200 characters, no other parameters), returns CSV with every cell quoted and formula prefixes neutralised, and commits a `controlled_substance.export` audit event (filter names and row count) before any byte is sent. It has a `ROUTE_INVENTORY` entry.
- **R8** The Rx recommendation path stays closed to scheduled drugs (#50). The Rx proposal route refuses a scheduled entry with a message pointing to manual recording.
- **R9 (K7)** `scheduleChip(medication)` in `public/app.js` shows `C-II` and so on plus the quantity and units, on the visit's prescription list and on the approval card.

## Out of scope
Inventory and dispensing reconciliation, state PDMP reporting, archive of the log (#53), extra-label fields (#52).
