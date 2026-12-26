# Tasks: #178 HA-02

- [x] T1 Spec, plan, tasks (this folder).
- [x] T2 RED: unit tests (`test/ha02-db-clock-unit.test.js`) for AC1, AC3, AC5.
- [x] T3 RED: contract additions in `test/storage-contract/authority.test.js` (`now`, `clockSource`) for K2.
- [x] T4 RED: `test/storage-contract/clock-skew.test.js` + runner `test/ha02-clock-skew.test.js` for AC1–AC4, AC6.
- [x] T5 RED: e2e `test/ha02-health-clock-e2e.test.js` for AC5.
- [x] T6 Save failing output to `evidence/red.log`.
- [x] T7 Implement port + adapters (`now`, `clockSource`).
- [x] T8 Implement durable state (`at`, rebase, decide/change time, `clock()`).
- [x] T9 Implement store leases and queued jobs on `t.now()`; leases.js comments.
- [x] T10 Implement jobs on transaction time.
- [x] T11 Implement `lib/clockSkew.js`, server health field and sampling; `.env.example`.
- [x] T12 GREEN: npm test with PostgreSQL 16, both eval replays; record in converge.md and `evidence/`.
- [x] T13 RED: `test/ha02-oidc-expiry.test.js` (F2 real callback at −5 and +5 min; F5 at both skews) → `evidence/red-f2-f5.log`.
- [x] T14 Explicit `ttlMs`/`notAfter` in durable state; the expiry lines in staffOidc on database time; `hit()` returns its time; jobs use `ttlMs`.
- [x] T15 GREEN: npm test with PostgreSQL 16 and both eval replays.
- [x] T16 RED: N1 cases in `test/ha02-oidc-expiry.test.js` (global `Date.now` ±5 min; live, expired, future iat; control) → `evidence/red-n1.log`.
- [x] T17 Read the database clock before validation; openid-client `clockSkew` set to the measured offset; iat checked on database time; `state.clockSource`.
- [x] T18 GREEN: npm test with PostgreSQL 16, both eval replays.
