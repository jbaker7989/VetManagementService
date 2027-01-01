# speckit.converge · #221

Live issue and planning base checked with `gh issue view 221 --json number,title,body,labels,url`, `git rev-parse HEAD origin/main` and `git ls-remote origin refs/heads/main`. The branch and remote main started at `bfb10c1ae197bf20ac63d3e749295b2df2b288d0`. Specify 1.0.13 exposed the Spec Kit actions in `specify artifact list --json`. `specify workflow list` reported no installed workflows, so the actions were applied as checked-in artifacts.

| AC | Delivered evidence |
| --- | --- |
| AC1 | The ADR compares database bytes with live object storage and selects PostgreSQL `bytea` with SQLite BLOB parity. The unit test rejects filesystem storage. The integration test ties the selection to the deploy Compose app stanza and sample environment. |
| AC2–AC3 | The contract and unit test cover the four input formats including HEIC, limits and server-only sanitization. The integration test exercises deliberate drift in the stated upload limit. |
| AC4–AC5 | The clinical record follows visit retention and archival. The integration test rejects retention and AI boundary drift. The normal CLI surfaces the missing-owner gate. |
| AC6 | The ADR quantifies per-clinic growth, reference-only snapshots and restore overhead. Integration verifies the scenario projections and rejects estimates above the encoded limits. |

## Test and gate evidence

| Stage | Exact command | Result |
| --- | --- | --- |
| Red | `node --test test/photo-policy-{unit,integration,e2e}.test.js` | Exit 1, 0 passed and 3 failed as expected. Unit had no policy checker module, integration had no ADR, and the E2E npm command exited 1. |
| Red, CLI diagnosis | `npm run check:photo-policy` | Exit 1, missing script. |
| Green | `node --test test/photo-policy-{unit,integration,e2e}.test.js` | Exit 0, 3 passed, 0 failed, 0 skipped. |
| CLI | `npm run --silent check:photo-policy` | Exit 0. Reports PostgreSQL and SQLite choices plus the blocked deployment gate. |
| Docs and config | `node --test test/docs-ha-adr.test.js test/envExample.test.js test/production-storage-unit.test.js test/model-data-governance.test.js` | Exit 0, 37 passed, 0 failed, 0 skipped. |
| Archive and recovery | `node --test test/archive-unit.test.js test/snapshots-archive-db-unit.test.js test/backup-retention.test.js` | Exit 0, 27 passed, 0 failed, 0 skipped. Local fixtures. |
| Combined rerun | `node --test test/photo-policy-{unit,integration,e2e}.test.js test/docs-ha-adr.test.js test/envExample.test.js test/production-storage-unit.test.js test/model-data-governance.test.js test/archive-unit.test.js test/snapshots-archive-db-unit.test.js test/backup-retention.test.js` | Exit 0, 67 passed, 0 failed, 0 skipped. |
| Diff | `git diff --cached --check` | Exit 0, no whitespace errors. |

T01–T06 deliver the scoped ADR, contract, CLI and evidence. Review and final-head CI remain merge gates. The owner decision and a representative backup/restore drill remain deployment gates for real photos. [#222](https://github.com/jbaker7989/VetManagementService/issues/222) can use the exact contract after ADR review. No live provider or live archive was exercised.
