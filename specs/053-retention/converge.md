# Convergence #53

All four acceptance criteria are implemented against the round 5 plan and contracts K4, K5 and K6. `spec.md`, `plan.md` and `tasks.md` record the clarify, checklist and analyze steps and the unit, integration and e2e mapping.

1. **AC1 Archive.**
   - `lib/storage/retainedTables.js` holds the exact K5 registry, the column allowlist and a read-only `sqlite_master`-aware source.
   - Each retained table with rows is delivered to its own class by the shared lane runner (`runLane`, extracted from `runArchiveCycle` with unchanged audit behaviour) and signed with the same Ed25519 signer.
   - The manifest format is distinct: `vetscribe.retained-archive.batch`.
   - Verify checks signatures, hashes, the batch chain, per-class coverage and the table's own `prev_hash` → `hash` chain (plus the full agent-message hash). Audit coverage is unchanged.
   - Reconcile and isolated restore cover the retained classes.
   - `agent.message` events stay in their audit class, which a test confirms.
   - Retained classes must be COMPLIANCE with at least 1827 days. A table with rows and no such class is refused before anything is sent.
2. **AC2 No early deletion.**
   - A trigger test covers every retained table present.
   - A grep guard covers `lib`, `scripts` and `server.js` for DELETE, UPDATE, DROP, ALTER, REPLACE and purge.
   - No purge job exists.
   - This is documented in the runbook.
3. **AC3 Revert and restore guard.**
   - `revertChange` and `restoreState` compute dropped saved entries before the safety snapshot and again under the write lock. They refuse with a clear message, and `--force` never bypasses this.
   - `--force-prescription --reason` (10 to 500 characters) commits `prescription.force_removed` with the target, `count` and visit scope, in the same transaction as the revert or restore.
   - The reason and the removed entries go into an append-only protected revision (kind `prescription_force`).
   - The CLI usage text is updated.
4. **AC4 Runbook.** `docs/devops/production-runbook.md` has a new section, "Retention: prescription records and agent messages (five years)". It covers the 5-year minimum, what is archived and where, the no-deletion guarantee, the revert and restore guard, export, verify and reconcile, and records requests by date range and by patient. Those use the #51 CSV export, the live API, and archive verify plus isolated restore with example queries.

## Deviations and notes

- **The free-text reason is not in audit metadata.** `lib/auditEvents.js` forbids free text in metadata by design. So the reason lives in the protected revision that the event references through `protectedRevisionRef`, and the event carries `count`, `source` and the target. No edit to `lib/auditEvents.js` was needed.
- **The archive reads retained tables through a read-only `node:sqlite` connection.** It does not use a store method, because `lib/store.js` (outside the revert and restore path) and `lib/storage/sqliteAuthority.js` are not #53 files.
- **The `controlled_substance_log` triggers are #51's.** The trigger test checks every present retained table that has triggers. On this branch the table is created only from the K4 DDL, without triggers. After #51 merges, the coordinator may tighten the test to require both tables to be present and protected.
- **`test/backups.test.js` was updated** for the intended AC3 behaviour change (see tasks.md).
- **`lib/backups.js`**: only `restoreSnapshot` and `revertChange` changed (K6). They gain `forcePrescription` and `onCommitted`.

## Validation

| Check | Result |
| --- | --- |
| `npm test` | 807/807 passed, no failures, cancellations or skips |
| `npm run test:eval -- --replay` | 36/36 cases, capture and safety 100% |
| `npm run test:eval -- --suite rx --replay` | 23/23 cases, all Rx metrics 100% |
| `npm run test:archive` (real Object Lock fixture, Docker) | 16/16 passed (14 existing + 2 new) |
| `git diff --check` | Clean |

There were no UI changes, so `test:browser` does not apply. There are no new HTTP routes and no new env vars. No prompt text changed, so the recordings are untouched. Data was synthetic and temporary only. No `.env` or `agent-home/memory/*.json` file was read, and nothing was pushed.
