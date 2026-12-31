# speckit.converge

Feature base `62835829481b1b6f5368b4ce9705cc4ed2ecfa70` is the reviewed #344 branch. Main was `8a38a5cb3c1a2337380720f1bf13e85e6bf874c7` when work started. The real PostgreSQL fixture runs legacy worker `87026260be40c646cbefa0ab0714e3fc517d3035` and reader-capable bridge `9f0a537e181b3023c11d9c55cbe72ef216f4d3c0` on the same authority as the current app.

| Acceptance criterion | Verified behavior |
| --- | --- |
| AC1 | The switch writer refused Pause during legacy overlap. The prior worker reproduced a destructive claim on the base without the gate. After an actual legacy backend drain and operator activation, the live legacy process and a restarted legacy process both failed to claim. The bridge left the held row intact. Chromium disabled Pause while the gate was pending. |
| AC2 | On made the original held job eligible after the worker restarted. The job linked to one reviewable proposal and one successful attempt audit. Duplicate switches did not duplicate work. |
| AC3 | Independent PostgreSQL connections and the pinned legacy and bridge processes exercised overlap, Off and duplicate Off, activation refusal with a live legacy session, Pause and On on one authority. |
| AC4 | An OIDC-authenticated administrator used the actual switch and visit approval HTTP routes. The normal background worker produced the held job's draft after resume, and the staff queue showed it. |
| AC5 | The mixed-clinic attempt rolled back. Administrative Off cancelled its own queued job. Resume preserved a future deadline, the current claim stopped at its first due page, and a legitimately expired reservation accrued one recovery audit and one success. The #261 switch and #344 publication suites ran on SQLite and PostgreSQL. |

## Commands and results

Node v24.20.0 and PostgreSQL 16.15 ran with synthetic data. The URL below points to a disposable local PostgreSQL fixture using the repository's test-only credential.

- [Red evidence](evidence/red.log) records the exact command, assertion and exit 1 before production edits.
- `VET_PG_TEST_URL=postgres://postgres:postgres-test-only@127.0.0.1:59072/postgres node --test test/remediation-343-{unit,integration,e2e}.test.js` passed 5 of 5 with exit 0.
- `VET_PG_TEST_URL=postgres://postgres:postgres-test-only@127.0.0.1:59072/postgres node --test test/remediation-34[0-4]-*.test.js test/ma1[56]-*.test.js test/storage-contract.test.js` passed 212 of 212 with exit 0 and zero skips. On the first run, 211 passed and the new E2E failed with a 503 on a history read because its polling audit competed with worker writes. The test now waits for the worker pass before reading the audited HTTP endpoint.
- `QA_CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' node --test test/browser/agent-switches.browser.test.js` passed 3 of 3 with exit 0.
- `git diff --cached --check` exited 0.

## Changed files

- Storage, switch and admin surface — `lib/storage/postgresAuthority.js`, `lib/store.js`, `server.js`, `public/agents.js`
- Rollout runbook — `docs/devops/database-migrations.md`
- Pinned fixture and tests — `test/helpers/hop-rollout-child.js`, `test/helpers/remediation343.js`, `test/remediation-343-unit.test.js`, `test/remediation-343-integration.test.js`, `test/remediation-343-e2e.test.js`, `test/browser/agent-switches.browser.test.js`
- Spec Kit — `spec.md`, `plan.md`, `tasks.md`, `clarify.md`, `checklist.md`, `analyze.md`, `converge.md`, `evidence/red.log` in this directory

## Release boundary

During legacy overlap, agent administration uses the gated application. After activation, the existing held representation supports rollback to the #342 bridge. The queued-work promise applies to Pause and On. An administrator's explicit Off retains the #261 cancellation contract. The PR and full CI follow the #344 merge, and the issue stays open until post-merge verification.
