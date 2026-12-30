# #342 tasks

- [ ] T1 · Unit (AC1, AC3). Lock down the legacy hash, old/bridge/active ledger decisions, corruption detection and archive mapping.
- [ ] T2 · PostgreSQL integration (AC1–AC3). Reproduce the unmodified-prior rejection and gate failure. Launch pinned prior, bridge and current app modules in separate Node.js processes, exercise both reader orders, verify chain and archive projection, and compare ledgers.
- [ ] T3 · PostgreSQL E2E (AC1, AC3, AC4). Run the production activation command against real login and session boundaries, then an authenticated close through the worker and admin conversation read. Verify rollout and rollback.
- [ ] T4 · Commit tests first, record expected red, then implement the bridge and explicit activation.
- [ ] T5 · Verify green, run affected regressions and repeat focused final verification. Record convergence and revision identities.

```sh
node --test test/remediation-342-{unit,integration,e2e}.test.js
bash scripts/compat-previous-release.sh "$VET_COMPAT_PREVIOUS_REF"
```
