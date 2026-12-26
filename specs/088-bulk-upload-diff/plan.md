# Plan: #88

## Design

**`lib/intake.js`**
- `planIntake(store, rows)` resolves each valid row as before, then:
  - rejects every row of a group that resolves to the same patient (same existing id, or the same lower-cased pet +
    owner name for new patients): "the same patient is in rows 2, 5; upload one row per patient";
  - builds `changes = buildDiff("upsert_patient", record, existing).changes`, with `highRisk` re-marked from
    `BULK_HIGH_RISK_FIELDS` on updates only (a re-confirmed weight isn't high-risk);
  - rejects a status change (`isActive` or `deathDate` changes on an update, or a create with `isActive: false` or a
    `deathDate`) with `DECEASED_REFUSAL`.
- `previewIntake` adds `row`, `changes` and `highRisk` to each patient entry (staff stream only).
- `commitIntake(store, plan, context, { checkedRows })` re-plans each row with a fresh `findPatient`:
  - computes the diff against the current record. It refuses a status change, and requires every change to be one
    staff saw (field, before and after);
  - skips an unticked high-risk row (the high-risk check runs on the re-planned diff, so a create turned update needs
    its tick too);
  - writes with `baseVersion` (`{ id, updatedAt }` for an update; `{ id: null, match }` for a create with an owner
    name). On `ProposalConflictError` it re-plans again, up to 3 tries, then rejects as changed since preview.
- Summary: `{ created, updated, rejected, skipped, patients }`. The log line keeps the action, id and row only.

**`lib/store.js`** (approved, local)
- `patientMatches(patient, { name, ownerName })`, the existing `findPatient` predicate, now named and shared.
- `trustedBaseVersion` accepts `match` on a patient create only, validated as two non-empty strings.
- `commitChangeIn` throws `ProposalConflictError` in the transaction when `match` is set and a patient matches.
  Writes are serialized on both adapters (SQLite `BEGIN IMMEDIATE`; PostgreSQL `SERIALIZABLE` plus the chain-head
  table lock), so the check and the insert can't interleave with another create.

**`server.js`** passes `checkedRows` (an array of integers, anything else is ignored) from the confirm body to
`commitIntake`. The upload route is unchanged except that it streams the richer preview.

**`public/app.js`, `public/index.html`**: the preview renders a diff table per row (field, before, after, with the
existing `⚠ high risk` flag) and an "I've checked these changes" checkbox on each high-risk row. Confirm sends the
ticked rows. The summary lists skipped rows. Values are escaped with the existing `escapeHtml`.

## Tests
| Level | File | Covers |
|---|---|---|
| Unit | `test/bulk-upload-diff-unit.test.js` | AC1 flags, AC2 refusal and skipping, AC3 subset rule and in-file duplicates, store `match` validation |
| Integration | `test/bulk-upload-diff-integration.test.js` | AC3 race on SQLite and PostgreSQL through `commitIntake` and the real store; `match` absent keeps old create behaviour |
| End-to-end | `test/bulk-upload-diff-e2e.test.js` | HTTP upload → preview → confirm through `server.js`: deceased refused, tick needed for weight, race gives no duplicate, duplicates rejected, values absent from audit metadata |
| Browser | `test/browser/bulk-upload-diff.browser.test.js` | diff table and tick box; confirm sends `checkedRows` |

The existing `test/intake.test.js` deep-equals the preview shape, so it's updated for the new fields.
