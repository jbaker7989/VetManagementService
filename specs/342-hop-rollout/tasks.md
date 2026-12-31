# #342 tasks

- [x] T1 · Unit (AC1, AC3). Lock down the legacy hash, old/bridge/active ledger decisions, corruption detection and archive mapping.
- [x] T2 · PostgreSQL integration (AC1–AC3). Reproduce the unmodified-prior rejection and gate failure. Launch pinned prior, bridge and current app modules in separate Node.js processes, exercise both reader orders, verify the chain and signed archive, compare ledgers and import a SQLite hop chain.
- [x] T3 · PostgreSQL E2E (AC1, AC3, AC4). Run the production activation and rollout preflight against real login and session boundaries, then exercise authenticated visit close through the normal worker and admin conversation read. Verify rollout and rollback.
- [x] T4 · Commit tests first, record expected red, then implement the bridge and explicit activation.
- [x] T5 · Verify green, run affected regressions and repeat focused final verification. Record convergence, revision identities and broader publication blockers.

```sh
node --test test/remediation-342-{unit,integration,e2e}.test.js
bash scripts/compat-previous-release.sh "$VET_COMPAT_PREVIOUS_REF"
```
