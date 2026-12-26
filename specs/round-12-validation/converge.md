# Round 12 independent validation

## Scope

Codex reviewed Claude's five story branches and integrated them in plan order. The validation candidate is `7ca7005` on top of `57f4870`. The candidate contains all production code and tests. The subsequent verification commit records the results.

| Issue | Claude commit | Evidence |
| --- | --- | --- |
| #179 | `437e948` | [Scheduled-work convergence](../179-ha03-scheduled-work/converge.md) |
| #186 | `127d94b` | [Operational metrics convergence](../186-obs01-metrics/converge.md) |
| #151 | `ae50238` | [Revision-version convergence](../151-same-ms-stale-approval/converge.md) |
| #217 | `3d0f433` | [Deterministic expiry convergence](../217-deterministic-approval-expiry/converge.md) |
| #207 | `358ef4b` | [Skill-removal convergence](../207-dep02-remove-unwired-skills/converge.md) |

## Review findings resolved in this batch

- #179 waits for verified clinic binding before acquiring a schedule lease. The catalog winner synchronizes its active version before running catalog flags. The three-process PostgreSQL test exercises normal retention, a paused holder, and a killed holder.
- #186 serves process metrics during a datastore outage. Clinic aggregates require a successful binding check. HTTP tests exercise a misbound clinic authority and a hanging binding check.
- #151 includes whole-state restores in the approval revision version. The equal-timestamp restore regression runs on both authorities.
- #217 uses an observable recorded/settled barrier and explicit expiry. Claude recorded 200 consecutive loaded trials per authority. SQLite uses sequential sweeps over separate stores and PostgreSQL also covers concurrent sweep settlement.
- #207 exercises the retired capabilities through the normal evaluation CLI. The full clinical replay is a separate gate.

## Independent results

| Check | Result |
| --- | --- |
| Focused PostgreSQL-backed integration run across all five stories | 60 passed |
| Full suite with PostgreSQL 16, `node --test --test-concurrency=2 test/*.test.js` | 1,616 passed, zero failures, cancellations or skips |
| Full suite without PostgreSQL, same command | 1,502 passed, zero failures or cancellations, 35 PostgreSQL-only skips |
| `npm run test:browser` in headless Chrome | 60 passed |
| `npm run test:docker` | 29 passed |
| `npm run test:archive` with PostgreSQL | 17 passed |
| `npm run test:eval -- --replay` | 36 cases, 100% capture and safety |
| `npm run test:eval -- --suite rx --replay` | 24 cases, passing thresholds |
| Dependency audit gate, Actionlint and `git diff --check` | Passed |

The first simultaneous run of the PostgreSQL, SQLite and browser suites had timing failures under load. Isolated reruns of all three passed on the same candidate. The wider suite has a distinct pre-existing timing issue tracked in #233.

A baseline comparison re-ran the story tests on `57f4870`. It observed 15 scheduled snapshot events over five intervals, rejection of the unrecognized scrape scope, HTTP 200 for the stale approval that should return 409, and discoverable retired skills. The independent first three features also passed 45 targeted tests together before the remaining two branches were merged.

## Follow-up bug stories

| Issue | Confirmed observation |
| --- | --- |
| [#231](https://github.com/jbaker7989/VetManagementService/issues/231) | A model request from an earlier circuit generation closed a pending half-open trial. |
| [#232](https://github.com/jbaker7989/VetManagementService/issues/232) | A one-off append failure removed an expired approval from the sweep without recording its terminal audit event. |
| [#233](https://github.com/jbaker7989/VetManagementService/issues/233) | The agent-workflow integration test failed under deliberately delayed observation of its short-lived proposals. |
| [#234](https://github.com/jbaker7989/VetManagementService/issues/234) | PostgreSQL ending an idle checked-out transaction emitted an unhandled client error and exited the app process. |

The follow-ups reproduce with synthetic fixtures and an unchanged baseline behavior. They are tracked independently of the five acceptance decisions.
