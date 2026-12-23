# Tasks

- [x] Read constitution, round 3 plan, issue and related code.
- [x] AC1/3: failing unit boundaries/config and startup tests.
- [x] AC2/4/5: failing real HTTP/SQLite and agent integration tests.
- [x] AC4: failing browser stale banner and blocked explanation tests.
- [x] AC5: failing smoke tests in both modes.
- [x] Implement age, route, agent, UI, smoke and documentation.
- [x] Run required regression/eval/browser suites; record convergence.
- [x] One local co-authored commit; no push or PR.

Failing-first evidence (before implementation):

- `node --test test/rx-catalog-age.test.js`: 10 tests, 0 pass / 10 fail.
  Age module absent, app accepted invalid config, blocked HTTP returned 200,
  response lacked catalog and validation lacked stale.
- Smoke name-filtered run: 1 test, 0 pass / 1 fail (age check absent).
- Browser name-filtered run: 2 tests, 0 pass / 2 fail (banner/disabled reason absent).

Coverage mapping: 5 boundary unit cases + config validation unit + app-startup
unit (AC1/3), real HTTP/SQLite denial and health/status integration (AC2/5),
HTTP warning response integration (AC4), real agent/A2A validation integration
and standalone block (AC2/4), full/config-only smoke system entry point (AC5),
2 Chrome end-to-end tests (AC4). 13 new distinct tests in total.
