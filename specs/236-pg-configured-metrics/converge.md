# Converge: #236 Configured PostgreSQL pool and retry metrics

| Requirement | Status | Evidence |
| --- | --- | --- |
| AC1: a normally configured PostgreSQL app exports pool samples, retry counters and the database source status | Met | Integration over HTTP (real selector, real `40001` retry counted as 1); e2e production `node server.js` (pool max 3, total 1–3, retries measured 0, `database` 1) |
| AC2: reuses the existing pool; failed or misbound storage and SQLite keep the documented behavior | Met | Unit (one pool and one adapter after 8 reads; closed, failed start, misbound and SQLite); integration (pool total = app backends in `pg_stat_activity`, 0 after close; wrong clinic; unreachable) |
| AC3: unit delegation, integration with real selector and PostgreSQL, e2e scrape without credentials or IDs | Met | 7 unit, 3 integration, 1 e2e; leak assertions on the exposition and process output |
| FR1–FR5 | Met | see the tasks.md map |

The implementation matches the plan: one delegating method in `lib/storage/select.js`; `lib/metrics.js`, `server.js`, the store and the migrations are unchanged; #237 is untouched. Docs: one missing-values row in `docs/devops/metrics.md`.

Red: 11 tests, 1 pass, 10 fail (no `metrics()` on the lazy authority; `database` source absent). Green: 11/11; related regressions 101/101; full `npm test` without PostgreSQL 1685 pass, 0 fail, 44 skipped. With PostgreSQL: 1820 pass, 1 fail, the known HA-03 load flake #242. It does not use metrics, and in isolated reruns it passed 3 of 4.

Outstanding: a second full PostgreSQL run after the teardown refactor was not finished at handoff. Codex runs the full matrix on the integrated revision. No new defects found.

Follow-up (Codex integration): the integration teardown raced a forced DROP DATABASE against closing sessions, giving an unhandled 57P01 (reproduced 10/40 under parallel stress). It now waits (bounded) for the backends to leave and drops without FORCE. Stress 0/80, and the OBS-01/03 + connection-loss + #236 set passes 57/57 three times. Evidence in `evidence/teardown.log`.
