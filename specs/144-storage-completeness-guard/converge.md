# DB-11 convergence

Branch `r19/144-storage-completeness-guard`. The standalone red-test commit is `4bf05c8`.

| AC | Unit | Integration | End to end |
| --- | --- | --- | --- |
| AC1 | [Node write APIs and the path policy](../../test/storage-writes.test.js) | A real process writes to temp and a child with a scrubbed environment writes to the repository, including via a symlink. The CLI rejects the repository destination. | [Recorded real server session](../../test/storage-guard-e2e.test.js) on SQLite and PostgreSQL. Both write-policy assertions expose existing runtime writes. |
| AC2 | [Map and Set scanner and its reviewed inventory](../../test/storage-completeness.test.js) | Reopening both adapters preserves OIDC rows, staff and chat sessions, pending uploads and approvals, proposal outcomes, rate windows, roster entries, catalog flags and acknowledgements, leases, and archive checkpoint state. An independent connection verifies archive lock contention. | The server restarts between initiating and completing OIDC login, reviewing a pending proposal, and confirming an upload. The existing staff and chat sessions and integration outcome still work. Shutdown snapshots contain the expected patient and visit counts. |

The CI test job invokes `npm run test:storage-guard`. It enables TLS on its disposable PostgreSQL service so the signed-in scenario uses the same storage selection rules as a configured clinic. Acorn parses source for the inventory check.

[Red evidence](evidence/red.log) · [Focused green and HTTP evidence](evidence/green.log) · [Gate outcomes](evidence/gates.log)

## Findings requiring follow-up

| ID | Severity | Evidence |
| --- | --- | --- |
| F1 | Important | Each single-server chat scenario creates, updates, and removes `agent-home/settings.json.lock`. The Pi settings loader takes the lock while reading its configuration. The trace reproduces the repository write with one server. |
| F2 | Important | PostgreSQL patient and visit mutations still write `VET_DATA_DIR/backups/changes.jsonl`. The compatibility projection in `lib/store.js` exports clinical revisions despite the PostgreSQL authority. The directory check independently finds the surviving `backups` directory. |
| F3 | Important | Existing timing-sensitive tests had additional local verification failures under high machine load. The full SQLite run reported an HTTP connection reset and cancelled its two-run replay test at 180 seconds. The PostgreSQL retry reported a delivery-lease fixture failure before the coordinator stopped full suites. The standalone clinical replay passed all 36 cases. |

The work stays in test tooling and CI. The strict assertions remain active for both production findings. The coordinator moved the final full-suite reruns to integration validation and requested targeted handoff checks.

## Shared files

- `package.json` and `package-lock.json` register the npm guard and the inventory parser.
- `.github/workflows/ci.yml` runs the guard in the test job and configures TLS for its disposable PostgreSQL service.
- `test/helpers/oidc-provider.js` adds optional TLS for an existing test fixture.
- `test/dependency-security.test.js` pins the new test-only parser in the existing dependency baseline.
