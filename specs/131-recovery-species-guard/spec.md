# #131 Bug: recovery revert/restore must re-check extra-label records after a species change

Governing plan: `docs/product/02-planning-and-alignment/plan-issues-138-142-131.md`, section 6. Related: #52 (MA-10 extra-label recording), #53 (MA-11 retention and `--force-prescription`), #90 (revert guards), #140 (snapshots in the database).

## Problem

`npm run restore -- revert <change-id>` and `npm run restore -- restore <snapshot-id>` write the earlier patient and visit records directly. They do not run #52's species-change check (`speciesChangeProblem`), so reverting a "cattle → dog" correction, or restoring a snapshot taken while the patient was recorded as cattle, can leave a food-animal patient holding an extra-label (AMDUCA) entry without a withdrawal time. Every other write path (store, preflight, tool, MCP proposals, structured upload) refuses that state. The operation needs no override flag today.

## Requirements and acceptance criteria

- **AC1 (issue AC1).** Revert and snapshot restore evaluate #52's rule against the exact proposed post-operation patients and visits, before any write and before the safety snapshot, and again inside the write transaction. If any visit would hold an extra-label entry that the rule refuses for its post-operation patient species, the operation is refused with a clear, value-free message that names only the visit identifier(s) and the way to proceed. Nothing changes: no record, audit event, revision or safety snapshot.
- **AC2 (issue AC2).** The refusal can be overridden only by the existing #53 operator path: `--force-prescription` together with `--reason "<text>"`, where the reason is trimmed and must be 10 to 500 characters. `--force` (the changed-since override) never overrides it. The override is committed in the same recovery transaction as the revert/restore event, as one new `prescription.force_species` audit event (target, visit scope and count only; never the reason or clinical values), caused by the `storage.restore` / `<type>.revert` event, with a protected revision (kind `prescription_force_species`) that keeps the trimmed reason and the affected entries exactly as they will be after the operation.
- **AC3 (issue AC3).** The `test.todo('follow-up #131: revert of a species change re-checks extra-label records')` in `test/extra-label-retest3.test.js` becomes a real, passing test.
- **AC4 (issue AC4).** The runbook recovery section (`docs/devops/production-runbook.md`, and the README recovery summary) documents the refusal, the override, and the audit evidence to verify.
- **AC5 (constitution III, plan section 6).** At least three new automated tests (unit, integration on a real authority, end-to-end through the ordinary `scripts/restore.js` CLI), each failing first.

## Clarify (decisions and assumptions)

- **One rule, not two.** The per-visit check is #52's `extraLabelProblem(entries, { species })` over the visit's `extraLabel: true` entries, exactly as `speciesChangeProblem` applies it. `speciesChangeProblem` moves unchanged into a new pure module `lib/speciesGuard.js` so the normal write path and recovery share one implementation; the store's normal paths keep their exact messages.
- **Which visits are affected.** A post-operation visit with at least one extra-label entry is evaluated when its species context changes or its extra-label entries change: the visit is new, it points at another patient, its patient's species differs (strict equality, `null`/absent treated alike), its patient is missing in either state, or its extra-label entries differ from the current ones. Visits the operation leaves untouched are not re-judged, so an unrelated restore is never blocked by data it does not change. A missing post-operation patient fails closed (unrecorded species needs a withdrawal time), as #52 does at prescribing time.
- **Valid cases stay valid.** Non-food species, a food-animal species whose entries carry a valid `withdrawalTime`, and a revert/restore that does not change species proceed with no flag, no extra event and no change in output.
- **Message contract.** `PrescriptionRetentionError`, code `PRESCRIPTION_SPECIES`, status 409. It names the operation (change/snapshot id), up to five visit ids (token-shaped ids only; anything else is shown as `unnamed visit`), and `and N more` beyond five. It never contains drug names, species, patient names/ids, reasons or the #52 detail text.
- **Override semantics.** One `--force-prescription --reason` covers both #53's dropped-prescription guard and this guard; each writes its own event. The override does not alter records: the operation applies exactly as proposed. The reason lives only in the protected revision.
- **Order of checks (revert).** #90 orphan check, changed-since check, #90 removal check, #53 dropped check, then the species check. For restore: snapshot validation (id, hash/quarantine, shape, `validateState`, clinic binding), reason validation, #53 dropped check, then the species check.
- **Race.** The same guard runs in a read before the safety snapshot and again inside the write transaction against the state read there. A change made between the two is caught by the second run; the write commits nothing.
- **Idempotency.** Repeating a forced restore of the same snapshot finds no change in species context and writes no second `prescription.force_species`. Repeating a forced revert is refused by the changed-since check unless `--force`; with `--force` it again changes nothing in species context.
- **Server stopped.** The runbook already mandates stopping the app; the CLI does not enforce it and this bug does not change that.
- **Out of scope.** No schema, migration, storage-port, adapter, HTTP route, env var, prompt or roster/catalog/archive-role change (#138/#142 own those). Normal write paths are untouched.

## Scenarios

1. Dog patient with an extra-label entry without withdrawal time; a recorded change set it from cattle to dog. `revert <change>` is refused naming the visit; `--force` is refused; `--force-prescription` without reason, with blank, short or 501-char reason is refused; with a valid reason it succeeds and is audited once.
2. A snapshot taken while the patient was cattle, restored after a dog correction and an extra-label entry, is refused and then forced the same way.
3. Several affected visits are all named (bounded); a visit whose patient is missing in the post-operation state fails closed.
4. A cat-to-dog revert, a cattle revert where entries have `withdrawalTime`, and an unrelated restore proceed unchanged.
5. A corrupt/quarantined or malformed snapshot is refused before the species guard and nothing changes.
6. A conflicting write between the precheck and the write transaction is refused inside the transaction and commits nothing.
