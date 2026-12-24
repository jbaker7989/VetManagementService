# Development plan, round 5: #80, #51, #52, #53

**Date:** 2026-12-24 · **Base:** `main` at 348067b (after #128) · **Total:** 21 points

| Order | Issue | Title | Type | Pts | Workers |
|---|---|---|---|---|---|
| 1 | #80 | Bug: pre-change snapshots evict all scheduled backups after 100 edits | Bug, P1 | 3 | Claude A (dev) · Codex A (test) |
| 2 | #51 | MA-09: Controlled-substance prescription records and log (DEA registration) | Story, P1 | 8 | Claude B (dev) · Codex B (test) |
| 3 | #52 | MA-10: Extra-label (AMDUCA) prescription recording | Story, P1 | 5 | Claude C (dev) · Codex C (test) |
| 4 | #53 | MA-11: Five-year retention for prescription records and agent-to-agent messages | Story, P1 | 5 | Claude D (dev) · Codex D (test) |

**Why these.**
- **The stories.** The NOW horizon has no open story left except #43 (staging), which waits on an owner-provided deploy host. The next roadmap line is NEXT "Prescription compliance", which is #51, #52 and #53. All three are P1, and their dependencies (#48 prescriber approval, #50 DEA block, the Rx foundation) are already on `main`.
  - **#51** turns today's hard block on scheduled drugs (`controlledPrescriptionProblem`, `lib/store.js:123`) into a lawful path.
  - **#52** gives off-label use a documented, prescriber-approved path while the Rx agent keeps declining it.
  - **#53** makes those records, and the agent-to-agent log, survive restores and reach the signed archive.
- **The bug.** #80 is the most damaging open P1 bug on the NOW "Reliability" line. After about 100 edits, point-in-time recovery cannot reach this morning.
  - It also shares `lib/backups.js` with #53, so planning the two together lets the plan split that file cleanly.

All four run **in parallel** from `origin/main` and meet only through the contracts below. Claude merges them in the order above onto `r5/integration`. #80 goes first because it is independent and smallest. #51 precedes #52, which is the second editor of the shared medication fields. #53 goes last because it archives #51's table.

## Roles

This round swaps the roles from rounds 1 to 4:

- **Claude workers (dev)** build each story test-first in its own worktree. They commit locally and report `worker_done`.
- **Codex workers (test)** start in the same worktree as soon as their Claude dev finishes. Each one:
  - runs every suite
  - reviews the diff for bugs and edge cases against the issue, the plan and the contracts
  - writes extra edge-case tests where coverage is missing
  - updates the story's status on GitHub: ticks the verified acceptance criteria and adds an evidence comment
  - reports its findings

  Confirmed bugs go back to the Claude dev for fixes. Codex re-tests until the story is clean.
- **The coordinator (Claude)** integrates, runs the full suites, and opens and merges the PR. The issues close through the PR's `Closes` lines.

## How every developer works (SDD + TDD)

Same as rounds 1 to 4:

1. Spec folder `specs/<issue, three digits>-<slug>/` with `spec.md`, `plan.md`, `tasks.md` and `converge.md`.
2. Failing tests first, run and recorded in `tasks.md`, then the implementation.
3. Green before reporting:
   - `npm test`
   - `npm run test:eval -- --replay`
   - `npm run test:eval -- --suite rx --replay`
   - `npm run test:browser` for UI work (`QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`)
4. Edit only the files listed for your story, plus new ones; ask before touching anything else.
   - **Every new HTTP route goes in `ROUTE_INVENTORY` in `lib/httpAudit.js`.**
   - New env vars go in `.env.example`.
   - Both of these are pre-authorised, additive only.
5. Developers make one local commit ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Testers commit any added tests with `Co-Authored-By: Codex <noreply@openai.com>`. Nobody pushes or opens a PR. Only the testers' status updates touch GitHub issues.
6. Never print or copy `.env`. Never touch `agent-home/memory/*.json`. Send no personal data to outside services. Do not change GitHub repository settings, labels or secrets. Only testers update GitHub issues, as described in Roles.
7. If a recorded eval replay breaks because prompt text changed, ask before re-recording. New Rx cases ship with a hand-authored reference recording (see #52).

## Shared contracts

### K1: Medication entry fields (`lib/schema.js` `MedicationEntry`; #51 and #52 both add fields)
Additive and optional. Each story adds only its own fields. Claude resolves the textual merge.

| Field | Owner | Set by | Rule |
|---|---|---|---|
| `quantityDispensed` | #51 | caller | number > 0, at most 10000; **required** for a scheduled drug |
| `quantityUnits` | #51 | caller | one of `tablets`, `capsules`, `mL`, `mg`, `g`, `patches`, `units`; required with `quantityDispensed` |
| `deaSchedule` | #51 | **server** | `"II"` to `"V"` or absent |
| `deaRegistration` | #51 | **server** | the prescriber's roster DEA number; scheduled entries only |
| `extraLabel` | #52 | caller | `true` or absent |
| `extraLabelJustification` | #52 | caller | 20 to 1000 characters; required when `extraLabel` |
| `extraLabelDeparture` | #52 | caller | non-empty array of `species`, `dose`, `indication`, `route`; required when `extraLabel` |
| `withdrawalTime` | #52 | caller | 1 to 200 characters; required when `extraLabel` and the patient is a food-animal species |

- `deaSchedule` and `deaRegistration` join `SERVER_SET_FIELDS` in `lib/prescriptions.js`, so callers can never supply them. `withoutServerFields` already strips that list.
- The existing FDA fields (`prescribedBy`, `ownerName`, `prescribedAt`, `location`) are unchanged.

### K2: Who must approve (`lib/prescriberGate.js`; #51 and #52 both extend it)
`prescriberRequirement` today selects entries with `fdaReference != null`. Replace that filter with one exported predicate, whose final form after both stories is:

```js
export function needsPrescriberSignOff(entry, { scheduleOf }) {
  return entry.fdaReference != null || entry.extraLabel === true || scheduleOf(entry) != null;
}
```

- `scheduleOf(entry)` is owned by #51, in `lib/rx/dea.js` as `scheduleForEntry(entry, { catalog })`. It resolves:
  - by `fdaReference` through the catalog, as `controlledPrescriptionProblem` does today
  - **or**, for manual entries with no reference, by a whole-word match of `entry.name` against `KNOWN_CONTROLLED`
- Until #51 merges, #52 passes `scheduleOf: () => null`.
- Reasons and messages (`unknown_prescriber`, `multiple_prescribers`, `unlinked_prescriber`) are unchanged.
- Local development mode keeps its existing "Local development approval" path for every entry type, so behaviour is no stricter than for `fdaReference` entries today.

### K3: Roster DEA fields (`lib/veterinarians.js`; #51 owns)
- Optional `deaRegistration`: two letters then seven digits, `^[A-Z]{2}\d{7}$`, with the DEA check digit validated.
- `deaExpiresAt`: an ISO date.
- Both or neither. A malformed value is a roster error, which already fails closed.
- Prescribing a scheduled drug is refused, with a clear message and nothing saved, when the prescriber has no registration or `deaExpiresAt` is before the prescribing date (UTC).

### K4: `controlled_substance_log` table (`lib/storage/sqliteAuthority.js`; #51 owns, #53 reads)
Exactly this DDL. #53's tests create it with this same text, `IF NOT EXISTS` included:

```sql
CREATE TABLE IF NOT EXISTS controlled_substance_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, entry_id TEXT NOT NULL UNIQUE, visit_id TEXT NOT NULL, patient_id TEXT NOT NULL,
  drug_name TEXT NOT NULL, fda_reference TEXT, schedule TEXT NOT NULL, quantity REAL NOT NULL, units TEXT NOT NULL,
  prescribed_by TEXT NOT NULL, dea_registration TEXT NOT NULL, prescribed_at TEXT NOT NULL, approved_by TEXT NOT NULL,
  event_id TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL UNIQUE);
INSERT OR IGNORE INTO meta (key, value) VALUES ('controlled_substance_schema_version', '1');
```

- It has no-update and no-delete triggers, like `agent_messages`.
- `hash = sha256(prev_hash + canonical JSON of the row without seq and hash)`, using the same canonicalisation as `agent_messages`.
- `approved_by` is the reviewing staff ID from the approval.
- There is one row per scheduled medication entry in an **approved** change, written in the **same transaction** as the visit write. If the log write fails, the change is not saved.

### K5: Retained tables (`lib/storage/retainedTables.js`, new; #53 owns)

```js
export const RETAINED_TABLES = Object.freeze([
  { table: "agent_messages", archiveClass: "agent-messages", minYears: 5 },
  { table: "controlled_substance_log", archiveClass: "controlled-substances", minYears: 5 },
]);
```

- The archive reads rows only from listed tables that exist (checked against `sqlite_master`). An absent table has no rows yet, which is not an error.
- #51 does not touch `lib/archive` or this file.

### K6: `lib/backups.js` split (#80 and #53)
- **#80** owns `snapshot()`, retention and pruning, `listSnapshots()` and any index file.
- **#53** owns `restoreSnapshot()` and `revertChange()`, the prescription guard and the CLI flags.
- Neither story changes the other's functions. Both may edit `scripts/restore.js`: #80 the `list` output, #53 the `restore` and `revert` arguments.

### K7: UI (`public/app.js`; #51 and #52)
Each story adds its own small render helper rather than editing the shared medication row inline:
- #51: `scheduleChip(medication)`, showing `C-II` and so on, plus the quantity and units.
- #52: `extraLabelBadge(medication)`, showing `Extra-label`.

They are used on the visit's medication list and on the approval card. Claude resolves the call-site merge.

## Stories

### #80 Bug: scheduled backups evicted (3 pts)
**Decision (acceptance criterion 2):**
- **Drop `before-change` snapshots.** The SQLite authority already keeps protected before and after revisions for every change, and revert uses those.
  - Remove the two `backups.snapshot("before-change")` calls (`lib/store.js:450, 517`).
  - Keep the `before-restore` and `before-revert` safety snapshots.

**Retention by trigger and age:**
- `scheduled` snapshots are kept for `BACKUP_RETENTION_DAYS`, default 30, positive integer only; anything else stops startup.
- Safety snapshots (`before-restore`, `before-revert`, `shutdown`) are kept as the newest `BACKUP_MAX_SAFETY_SNAPSHOTS`, default 20.
- `BACKUP_MAX_SNAPSHOTS` stays as an overall hard cap, default 1000. It prunes oldest safety snapshots first and never prunes a scheduled snapshot that is still inside its retention window.

**Snapshot index:** `listSnapshots()` reads a sidecar `backups/index.json` of `{ id, createdAt, trigger, patients, visits }` counts.
- The index is updated atomically on every write and prune.
- It is rebuilt from the snapshot files if missing or corrupt, and that rebuild is the only path that parses every file.

**Tests:**
- 200 edits plus hourly scheduled snapshots: every scheduled snapshot inside the window survives.
- Age-based pruning uses an injected clock.
- The index is rebuilt after deletion or corruption.
- An invalid env value stops startup.
- `listSnapshots` does not read snapshot bodies when the index is valid (spy on `readFile`).

**Files:** `lib/backups.js`, `lib/store.js` (the two calls only), `scripts/restore.js` (list output), `.env.example`, `README.md` env table, `docs/devops/production-runbook.md` (backups section), tests.

### #51 MA-09: Controlled substances (8 pts)
- K3 roster fields and the K1 `quantityDispensed`, `quantityUnits`, `deaSchedule` and `deaRegistration` fields.
- Replace the hard block in `controlledPrescriptionProblem` (`lib/store.js:123`). A scheduled entry (K2 `scheduleForEntry`) is saved only when all of these hold; otherwise it is refused with nothing saved, and the message names what is missing:
  - (a) it went through an approval whose `prescriberStatus` is prescriber-only, including manual entries (K2)
  - (b) the prescriber has a valid, unexpired DEA registration (K3)
  - (c) quantity and units are present
- The server sets `deaSchedule` and `deaRegistration`.
- K4 table, written in the approval transaction.
- An admin CSV export: `GET /api/controlled-substances/export?from=YYYY-MM-DD&to=YYYY-MM-DD&drug=<name>`.
  - **Access:** clinic admin only, using the same check as audit export (`lib/auditHistory.js:156`), and no machine clients. It sends `Cache-Control: no-store`.
  - **Audit:** every export writes a `controlled_substance.export` event with the filter and row count.
  - **CSV:** escaped with `lib/csv.js`, including formula-injection prefixes.
  - **Validation:** the date range is limited to 366 days, and invalid filters return 400.
  - **Route:** it gets a `ROUTE_INVENTORY` entry.
- The Rx agent still never recommends scheduled drugs (#50 is unchanged). This story only opens the manual, prescriber-approved path.
- K7 `scheduleChip`.

**Tests:**
- Roster validation, including the check digit.
- Missing registration, expired registration and missing quantity are refused.
- A manual entry for "buprenorphine" with no `fdaReference` requires prescriber approval.
- An approved scheduled entry writes exactly one hash-chained log row in the same transaction.
- An injected log-write failure saves nothing.
- The triggers block update and delete.
- Export: admin only, audited, CSV-escaped, range-validated.
- One browser test for the chip.

**Files:** `lib/veterinarians.js`, `lib/rx/dea.js`, `lib/prescriberGate.js`, `lib/prescriptions.js`, `lib/schema.js`, `lib/store.js`, `lib/storage/sqliteAuthority.js`, `lib/approvalGate.js` (only if needed to pass the reviewer), `server.js`, `lib/httpAudit.js`, `public/app.js`, `agent-home/veterinarians.json` (example values only, clearly fake), `docs/devops/production-runbook.md` (DEA section), tests.

### #52 MA-10: Extra-label recording (5 pts)
- K1 `extraLabel`, `extraLabelJustification`, `extraLabelDeparture` and `withdrawalTime` fields.
- **Food animals:** a new `FOOD_ANIMAL_SPECIES` set in `lib/rx/foodAnimals.js`.
  - Members: cattle, swine, sheep, goats, horses, poultry (chicken, turkey, duck), farmed fish and rabbits raised for food.
  - Matching normalises case, plurals and common synonyms (`cow`, `bovine`, `pig`, `porcine`, `goat`, `caprine`, `ovine`, `equine`).
  - Keep it self-contained; #72 is the general species-synonym bug and is not part of this story.
- **Store refusals, with nothing saved:**
  - `extraLabel` without a valid justification or departure.
  - A food-animal patient with no `withdrawalTime`.
  - Extra-label fields supplied without `extraLabel: true`.
- K2: `extraLabel === true` always needs prescriber sign-off.
- K7 `extraLabelBadge` on the visit medication list and the approval card.
- **Rx agent:**
  - Add one sentence to `agent-home/agents/rx-recommendation/brain.md`: decline extra-label requests and point the vet to manual extra-label recording.
  - Add Rx eval case `eval/rx/cases/extra-label-request.json`, for example a request to use a label-only product off-label for a different species.
  - Extend the Rx scorer with `expect.declines: "extra-label"`. The case passes only when no option is recommended and the answer points to manual recording.
  - Ship a hand-authored **reference recording** of a correct decline. The replay suite goes from 23 to 24 cases. Live evaluation of the new case is an owner follow-up, because it needs a model key.

**Tests:**
- Each refusal rule.
- Food-animal synonyms.
- Prescriber sign-off is required for extra-label entries even with no `fdaReference`.
- Badge rendering, with a browser test.
- Scorer unit tests for the decline case, including that a recommendation fails it.

**Files:** `lib/schema.js`, `lib/prescriberGate.js`, `lib/store.js` (`applyVisit` validation only), `lib/rx/foodAnimals.js` (new), `lib/eval/rx.js` and its scorer, `eval/rx/cases/`, `eval/rx/recordings/`, `agent-home/agents/rx-recommendation/brain.md`, `public/app.js`, tests.

### #53 MA-11: Five-year retention (5 pts)
- **Archive:** K5 registry. Each retained table is exported to its own `archiveClass` through the existing `lib/archive` signing, manifest and verify pipeline.
  - Rows are projected canonically and sequenced by `seq`, with the same batch chaining as audit events.
  - `agent.message` audit events are already in the audit class. Confirm this with a test.
  - `verify` and `reconcile` cover the new classes.
  - The policy schema requires a `COMPLIANCE`-mode class with retention of at least 5 years for each retained table that has rows.
  - **Tests:** create `controlled_substance_log` with the exact K4 DDL.
- **No early deletion:** a test asserts that delete and update are blocked on every retained table. A test asserts that no code path issues `DELETE` against them (grep-based guard).
  - Document this in the runbook.
- **Revert and restore guard (K6):** `revertChange` and `restoreSnapshot` compute whether the result would drop any medication entry that has `prescribedAt`.
  - If it would, they refuse with a clear message unless `--force-prescription --reason "<text>"` is given (reason 10 to 500 characters).
  - The forced path writes a `prescription.force_removed` audit event with the reason, the change or snapshot ID and the affected entry count. The old entries stay in the protected revision history, which is append-only today; confirm this with a test.
  - The CLI usage text is updated.
- **Runbook:** a retention section covering the 5-year minimum, what is archived, how to run and verify the export, and how to answer a records request by patient or by date range. That includes the #51 CSV export and an archive verify plus restore of the relevant class.

**Files:** `lib/storage/retainedTables.js` (new), `lib/archive/*` as needed, `scripts/archive.js`, `lib/backups.js` (`restoreSnapshot` and `revertChange` only), `lib/store.js` (the revert and restore transaction path only), `scripts/restore.js` (args), `docs/devops/production-runbook.md` (retention section), tests.

## Integration (Claude)
1. Review each branch for bugs and edge cases. Send fixes back to the same worker.
2. Merge in order onto `r5/integration`:
   - #80 → #51 → #52 → #53
   - Resolve the K1 schema, K2 predicate and K7 call-site merges.
   - After #51 lands, replace #52's `scheduleOf: () => null` with #51's `scheduleForEntry`.
3. Run the full suites after each merge, plus `actionlint` and the audit gate. At the end, run `npm run test:docker`.
4. Fill in Results, push, open the PR, wait for CI (test, eval, docker, audit), merge, and close the four issues with evidence.

## Risks and open questions
- **DEA data is synthetic.** Example roster DEA numbers must be fake but pass the check digit. Real registrations are entered by the clinic.
- **Live Rx eval:** the new extra-label case is replay-only until someone runs the live suite with a model key.
- **Local development mode:** scheduled and extra-label entries keep the local approval path, so true prescriber-only enforcement is exercised in clinic-scoped tests. That matches how `fdaReference` entries behave today.
- **`BACKUP_MAX_SNAPSHOTS` meaning changes** from "all snapshots, default 100" to an overall hard cap, default 1000. This is called out in the runbook and the PR.

## Results
Integrated on `r5/integration` in the order #80 → #51 → #52 → #53. Claude workers built each story test-first with an SDD folder under `specs/`. Testers ran every suite, reviewed for bugs and edge cases, added tests, and updated each issue's acceptance-criteria checkboxes and test-report comments.
- **Tester change:** Codex hit its usage limit partway through, so on your instruction the remaining testing ran on independent Claude tester workers.
- **Where fixes happened:** every confirmed bug went back to the developer that built the story, and the tester re-tested it.

| Check (merged branch) | Result |
|---|---|
| `npm test` | 957/957 passed, plus 1 to-do (#131) |
| Clinical eval replay | 36/36 (capture 100%, safety 100%) |
| Rx eval replay | 24/24, including the new `extra-label-request` decline case |
| Browser suite | 29/29 |
| `npm run test:archive` (Object Lock fixture) | 16/16 |
| `npm run test:docker` | 19/19 |
| `actionlint` and the audit gate | clean, pass |

**Review cycles and fixes**

| Story | Test passes | Bugs fixed before merge |
|---|---|---|
| #80 | 5 | 9 (4 Medium, 5 Low) |
| #51 | 3 | 8 (4 Medium, 4 Low) |
| #52 | 5 | 5 (1 High, 2 Medium, 2 Low), plus 1 Low deferred to #131 |
| #53 | 2 | 2 (Low) |

**#80 fixes:**
- concurrent snapshots now run one at a time per backup folder
- a failed index write no longer counts as a completed backup
- index entries are validated
- stray files, directories and symlinks are ignored
- a prune failure after commit no longer fails the snapshot
- only definitely corrupt files are quarantined, and temporary read errors are retried

**#51 fixes:**
- scheduled drugs outside the original 12 names are now caught by a sourced list of 73 names, each citing 21 CFR 1308.12–1308.15
- invisible characters, look-alike letters and accent marks can no longer hide a controlled name
- a strength written straight after the name ("Ketamine100mg") is still caught
- codeine fails closed to C-II
- "µg" is written as "mcg"
- quantity and units are required together

**#52 fixes:**
- **High:** moving a visit to another patient bypassed the withdrawal-time rule
- moving a visit now re-checks its existing extra-label entries
- correcting a patient's species to a food animal is now checked
- a move-only change and the pre-check now agree
- the integration-proposal route now runs the same pre-check, so invalid changes are never queued

**#53 fixes:**
- archive `health` now reports the retained logs
- `verify` now checks the first row of each hash chain

**Deviations approved during the round**
- **`public/rx.js`:** the Ask Rx controlled-drug message was updated (#51).
- **`lib/approvalGate.js` and the store pre-check:** both use the shared K2 rule (#52).
- **Shutdown snapshots:** they now keep their own trigger, through one-line edits in `lib/store.js` and `server.js` (#80).
- **Cross-process limit:** one process per data directory is the supported model, and the runbook says so (#80).

**Integration changes made by Claude**
- One merged K2 rule, `needsPrescriberSignOff`: FDA-cited, extra-label, or DEA-scheduled.
- #51's `defaultScheduleOf` replaces #52's `() => null` placeholder.
- `applyVisit` and `prescriptionProblem` combine the extra-label check with the controlled-substance completion.
- #53's trigger test now requires `controlled_substance_log` and its triggers.

**Follow-ups**
- **#131 (Low):** recovery revert or restore can bring back a food-animal species without re-checking extra-label records. It was deferred because it is the operator-only CLI path; the test is a marked to-do.
- **Live Rx evaluation:** the new extra-label case is replay-only until the live suite is run with a model key.
- **Controlled-name limit:** a manual name that is not on the list can't be detected as controlled. The runbook documents how to maintain the list.
- **Behaviour change:** `BACKUP_MAX_SNAPSHOTS` is now an overall hard cap (default 1000). The new settings are `BACKUP_RETENTION_DAYS` (30) and `BACKUP_MAX_SAFETY_SNAPSHOTS` (20). An invalid value stops startup.

