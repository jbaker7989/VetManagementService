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
