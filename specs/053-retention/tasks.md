# Tasks and acceptance mapping #53

- [x] Read the constitution, the round 5 plan (K4, K5, K6), the issue and the `lib/archive` pipeline. Ran clarify, checklist and analyze (see `spec.md` and `plan.md`).
- [x] **Unit** (`test/retention-unit.test.js`, 6 tests):
  - the K5 registry is exact and frozen, and 5 years is 1827 days (AC1)
  - allowlisted row projection and record checks (AC1)
  - bounded, contiguous retained batches with their own signed manifest format and tamper detection (AC1)
  - the policy requires five-year COMPLIANCE retained classes, refuses classification into them, and keeps `agent.message` in the audit class (AC1)
  - `droppedPrescriptions`: removed, rewritten and duplicate entries, and a reverted creation (AC3)
  - force reason bounds (AC3)
- [x] **Integration** (`test/retention-integration.test.js`, 7 tests):
  - triggers block UPDATE and DELETE on every retained table present in the real authority (AC2)
  - grep guard: no DELETE, UPDATE, DROP, ALTER, REPLACE or purge targets a retained table (AC2)
  - the read-only source treats an absent table as empty and never creates the file (AC1)
  - full pipeline over real SQLite: the audit lane with `agent.message` events, retained delivery with incremental rows, verify with audit coverage unchanged, isolated restore with `archived_retained_rows`, operator reconcile of a lost retained checkpoint, and tamper detection (AC1)
  - a table with rows and no five-year class is refused and nothing is sent; absent or empty tables need no class (AC1)
  - revert guard: refused, `--force` does not bypass it, a short reason is refused, nothing changes and no snapshot is taken; the forced path writes the audit event and the protected revision, and earlier revisions are byte-identical (AC3)
  - restore guard: refused, then forced in one transaction; the restore revision keeps the entry; a restore that drops nothing needs no force (AC3)
- [x] **End-to-end** (`test/retention-e2e.test.js`, 1 test, in `npm test`): the real `scripts/restore.js` CLI shows the usage text, refuses revert and restore, rejects a flag without a reason or with a short reason, accepts a reasoned forced revert, and the audit event and history are checked afterwards (AC3).
- [x] **End-to-end, real Object Lock provider** (`test/archive/retention.archive.test.js`, 2 tests, in `npm run test:archive`):
  - the `scripts/archive.js` commands `policy-check`, `run`, `verify`, `health` and `restore` with agent messages and K4 rows (AC1)
  - `run` refuses (exit 2) a table with rows and no class (AC1)
- [x] Existing regression `test/backups.test.js` ("CLI can rehearse recovery…"): the injected entry in that rehearsal is a saved prescription, so the test now expects the refusal and then uses `--force-prescription --reason`, asserting `prescription.force_removed`. This is the intended AC3 behaviour change.
- [x] Runbook retention section (AC4).
- [x] Required suites, converge and one local commit.

## Failing-first evidence

The tests were written first. Run with module stubs that export the planned names but throw `not implemented`, or are empty, so the failures are behavioural, not import errors:

```
node --test test/retention-unit.test.js test/retention-integration.test.js test/retention-e2e.test.js
ℹ tests 14   ℹ pass 0   ℹ fail 14
✖ retention-e2e: the recovery CLI refuses to revert away a saved prescription …   -> usage text has no --force-prescription --reason "<text>"
✖ retention-integration: every retained table that exists blocks UPDATE and DELETE … -> Error: not implemented (presentRetainedTables)
✖ retention-integration: no code path deletes … (grep guard)                      -> deepEqual failed (empty registry)
✖ retention-integration: the read-only source …                                    -> Error: not implemented
✖ retention-integration: … archive, verify, reconcile and restore                  -> Error: not implemented
✖ retention-integration: a retained table with rows and no five-year class …       -> Error: not implemented
✖ retention-integration: revert refuses to drop a saved prescription …             -> validation function returned false (revert was not refused)
✖ retention-integration: snapshot restore refuses to drop a saved prescription …   -> validation function returned false (restore was not refused)
✖ retention-unit: (all 6)                                                          -> registry empty / Error: not implemented
```

The first implementation pass left 2 of 14 failing. The tests called the store's internal snapshot helper (`store.backups`) instead of the recovery API that the CLI builds (`createBackups({ store })`). The tests were corrected, and all 14 then passed. The first full `npm test` had 806/807 passing; the one failure was the AC3 behaviour change in `test/backups.test.js` described above.
