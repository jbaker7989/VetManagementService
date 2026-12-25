# Tasks

- [x] Read constitution, whole round plan and issue.
- [x] AC4 unit strict filter/date parsing.
- [x] AC5 integration atomic index, context and ready rebuild.
- [x] AC3/4 HTTP end-to-end paging, filters, refusal and deduplicated chain alert.
- [x] AC1/2/3 Chrome admin tab, text rendering and chain banner.
- [x] Implement, run all required suites and converge; local commit follows.

## Failing-first evidence

Before implementation, `node --test test/conversation-viewer.test.js`: 0/3
passed. Unit failed because parseAgentQuery was undefined; integration failed with
`temp.store.listAgentConversations is not a function`; HTTP expected 403 but got
404 on the missing conversation route. Before UI implementation,
`QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node --test test/browser/conversation-viewer.browser.test.js`:
0/1 passed (`no result` instead of `passed`, absent tab).

Focused initial implementation: 3/3 and Chrome 1/1 passed. Added further regression
coverage for legacy audit linkage, validation retries, staff denial, cursor binding,
ordered message paging and fail-closed/concurrent alert persistence.

Additional failing-first hardening: the original-request context unit test failed
with `p-moved !== p-1`. Fixed envelope identifiers now take precedence over the
current visit's patient when rebuilding old conversations after a visit move.

## Coverage and acceptance mapping

- AC4 unit: strict query vocabulary, repeated/unknown parameters, identifiers,
  calendar validity, date ordering and maximum span; original request context.
- AC5 SQLite integration: one summary per conversation, first route/context retained,
  terminal outcome/last sequence, failed index write rolls back the permanent message,
  missing table rebuilt on readiness, audit-only legacy context and validation retry.
- AC3/4 HTTP end-to-end: machine audit scope, staff 403, both directions of agent
  matching, patient/visit/kind/conversation/date filters, invalid values, list cursors
  bound to filters, ordered message pages, durable filter-name/count auditing,
  tampering, concurrent deduplication and 503 when alert persistence fails.
- AC1/2/3 Chrome: admin tab and list/detail, all four message kinds, escaped script
  text with IDs/hashes, intact banner, first broken row plus one alert, hidden tab
  for a veterinarian. Uses real HTTP, SQLite and OIDC synthetic fixtures.

Initial full runs exposed the route-inventory test's static expected disclosure list;
updated it for the new route. Existing 600ms delivery-lease and 300ms archive-lock
process tests failed under concurrent suites; Chrome sometimes emitted a passing
DOM then failed its native teardown watchdog. Serial full-suite reruns are recorded
in converge.md; no production behavior or replay recordings were changed for these.


## Final required-suite results

- `npm test -- --test-concurrency=1`: 964 tests, 963 passed, 0 failed, 1 existing TODO.
- `npm run test:eval -- --replay`: 36 cases, 100% capture, 100% safety, PASS.
- `npm run test:eval -- --suite rx --replay`: 24 cases, PASS on all score dimensions.
- `QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser -- --test-concurrency=1`: 32 passed, 0 failed.
- `npm run test:archive`: 16 passed, 0 failed.

The exact ordinary npm/browser commands were attempted first. Serial runner
arguments were needed for a reliable full pass on this shared host: the parallel
regression run hit the old 600ms lease, 300ms archive-lock, and eval CLI timeout
checks; the parallel Chrome run hit native teardown watchdogs. No timing assertions
or unrelated implementation were changed. No recordings were re-recorded.
