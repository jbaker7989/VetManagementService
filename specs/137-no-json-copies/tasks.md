# Tasks and acceptance mapping

- [x] Read constitution, round 7 and round 8 plans and issue #137.
- [x] Create Spec Kit requirements, plan and test mapping.
- [x] Write and run failing tests before implementation; record output (Codex, round 7).
- [x] Implement collection projection removal, CLI and K3 migration/trigger (Codex, round 7).
- [x] Update existing storage/Docker tests and operator docs (Codex, round 7).
- [x] Round 8: review the partial work against the issue, the plan and K3 (Claude; see plan.md).
- [x] Round 8: failing tests for the export hardening, then the implementation.
- [x] Run required suites and converge.
- [x] Make one local co-authored commit and report results.

| Level | New coverage (`test/no-json-copies.test.js` unless noted) | Acceptance |
|---|---|---|
| Unit | CLI options reject missing/unsupported format and unknown switches | AC2 |
| Unit | Default output is `<data-dir>/backups/exports/<time>`; `--out` equal to the data directory is refused | AC2 |
| Integration | Adapter contract "meta `clinic_id` is write-once" (`test/storage-contract/authority.test.js`) | AC3 |
| Integration | No collection JSON after writes or restart | AC1 |
| Integration | Legacy marker migrates by rename; a later mismatching marker fails readiness | AC4 |
| Integration | SQL cannot delete, rename or replace the binding | AC3 |
| Integration | Export emits no files when the audit commit fails | AC2 |
| Integration | Export refuses a data directory with no database and creates nothing | AC2 |
| Integration | Unwritable `--out`: no files, `data.exported` failure with a closed reason, CLI exits non-zero | AC2 |
| End-to-end | `npm run export` over SQLite: exported rows, counts, audit attribution, no marker | AC2, AC4 |
| End-to-end (Docker) | Volume holds no `patients.json`, `visits.json` or `.clinic-id`; export in the container | AC1, AC2, AC5 |

## Failing-first evidence

Round 7 (Codex), before implementation: `node --test test/no-json-copies.test.js test/storage-contract.test.js` ran 21 tests: 16 passed, 5 failed (`evidence/red.log`). The expected failures were: the export script was missing; `patients.json` was created after a mutation; the marker remained with no meta binding; changing `clinic_id` did not reject.

Round 8 (Claude), before the export hardening: `node --test test/no-json-copies.test.js` ran 8 tests: 6 passed, 2 failed (`evidence/red-hardening.log`):

```
✖ #137 unit: export defaults to a git-ignored backups/exports folder and refuses the data directory as output
✖ #137 integration: export refuses a data directory with no clinic database and creates nothing
ℹ tests 8
ℹ pass 6
ℹ fail 2
```

After the implementation, all 8 pass.

Round 8 review fix (write order), before the fix: `node --test --test-name-pattern=unwritable test/no-json-copies.test.js` failed because the failed export was audited as `success` (`evidence/red-write-order.log`):

```
✖ #137 integration: an unwritable --out leaves no files, audits a failed export with a closed reason and exits non-zero
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  + 'success'
```

After the fix, all 9 tests in the file pass.

## Final results (round 8)

| Suite | Result | Evidence |
|---|---|---|
| `npm test -- --test-concurrency=2` | 1026 tests: 1025 pass, 0 fail, 1 todo (existing #131) | `evidence/npm-test.log` |
| `npm run test:eval -- --replay` | PASS, capture 100%, safety 100%, 36 cases | `evidence/eval.log` |
| `npm run test:eval -- --suite rx --replay` | PASS, 24 cases | `evidence/eval-rx.log` |
| `npm run test:archive` | 16 pass, 0 fail | `evidence/archive.log` |
| `npm run test:docker` | 20 pass, 0 fail, 0 skipped | `evidence/docker.log` |

Browser tests: not run, because no UI changed.
