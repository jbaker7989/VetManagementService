# #53 MA-11: Five-year retention for prescription records and agent-to-agent messages

Issue: https://github.com/jbaker7989/VetManagementService/issues/53 · Plan: `docs/product/02-planning-and-alignment/plan-dev-round-5.md` (section "#53 MA-11", contracts K4, K5, K6).

As a practice owner, I want prescription records and agent conversations kept for at least five years, archived off the server, so we can answer any regulator or legal request.

## Acceptance criteria

1. **AC1 Archive.** `agent_messages`, `controlled_substance_log` and `agent.message` audit events are included in the S3 audit archive export (`lib/archive`) with the same signing and verification.
   - The K5 registry `RETAINED_TABLES` (`lib/storage/retainedTables.js`) names each retained table, its `archiveClass` and its `minYears`.
   - Each retained table with rows is exported to its own `archiveClass`. Rows are projected canonically by a per-table column allowlist and sequenced by `seq`. Batches are chained, hashed and Ed25519-signed exactly like audit batches.
   - A listed table that is absent (checked against `sqlite_master`) has no rows. That is not an error.
   - `verify`, `reconcile` and `restore` cover the retained classes. Verification also checks that the archived rows' own `prev_hash` → `hash` links are continuous.
   - `agent.message` audit events stay in the audit class that the policy's classification gives them.
   - The policy must declare a `COMPLIANCE`-mode class with at least `minYears` of retention (1827 days for 5 years, allowing two leap days) for every retained class it names. The archive refuses to run, with nothing sent, when a retained table has rows and the policy has no such class. Classification rules cannot send audit events to a retained class.
2. **AC2 No early deletion.** Database triggers block `UPDATE` and `DELETE` on every retained table that exists. No code path issues `DELETE`, `UPDATE`, `DROP` or `ALTER` against a retained table (grep-based guard test). There is no purge job. This is documented in the runbook.
3. **AC3 Revert and restore guard.** `revertChange` and `restoreSnapshot` compute whether the result would drop any saved medication entry (one with `prescribedAt`).
   - If it would, they refuse with a clear message, and nothing changes and no safety snapshot is taken, unless `--force-prescription --reason "<text>"` is given. The reason must be 10 to 500 characters.
   - The forced path writes a `prescription.force_removed` audit event in the same transaction, with the change or snapshot ID as its target and the affected entry count.
   - The old entries stay in the protected revision history (append-only), which a test confirms.
   - The CLI usage text is updated.
4. **AC4 Runbook.** `docs/devops/production-runbook.md` has a retention section. It covers the 5-year minimum, what is archived, how to run and verify the export, and how to answer a records request by patient or by date range, including the #51 CSV export and an archive verify plus restore of the relevant class.

## Clarifications

- **Where the free-text reason lives.** Audit metadata is a closed vocabulary (`lib/auditEvents.js`) that never carries free text. So the `prescription.force_removed` event carries only `count`, `source: "recovery"` and the target. The reason, the affected entries and the target are stored in a protected revision of kind `prescription_force`, which the event references through `protectedRevisionRef`. The archive therefore records that a forced removal happened and how many entries it affected (`hasProtectedRevision: true`). The reason stays in the clinic's protected history, like every other record value.
- **"Dropped" means not preserved unchanged.** An entry counts as dropped when the visit after the operation has no deep-equal copy of it, whether the visit is gone or the entry was removed or rewritten. Duplicates are counted as a multiset.
- **How the archive reads retained tables.** `lib/store.js` has no public reader for `controlled_substance_log`, and `lib/storage/sqliteAuthority.js` is not ours to edit. So the archive opens the authority database **read-only** (`node:sqlite`, `readOnly: true`) and reads only registry tables and their allowlisted columns. It never writes the source.
- **Checkpoints.** Each retained class has its own checkpoint journal under `<checkpointDir>/retained/<archiveClass>/`. Retained sequences are independent of audit sequences, so coverage is checked per class.
- **The #51 table.** `controlled_substance_log` is not present on this branch. Tests create it with the exact K4 DDL. The trigger test covers every retained table that exists, so it picks up #51's triggers after integration.

## Out of scope

Legal-hold UI (the existing archive holds already apply). Production activation of the archive, which still needs an approved policy (#18).
