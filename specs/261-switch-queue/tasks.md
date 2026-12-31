# Tasks for #261

- [x] Reproduce historical paging red and green using the original commands (AC1, AC3, AC4).
- [x] Extend `ma16-switch-paging-unit.test.js` for empty and exact-boundary cursor/limit calls (AC1, AC3, AC4).
- [x] In `ma16-switch-paging-integration.test.js`, cover mixed statuses and expiry, measured pages and rollback, and commit orderings for off, reservation, and admission on both stores (AC1–AC4).
- [x] In `ma16-switch-paging-e2e.test.js`, verify authenticated pause/off and both worker outcomes via the background worker (AC1–AC4).
- [x] Run the candidate tests before implementation, keep a tests-only checkpoint, then fix the admission and waiting-state races (AC1, AC2, AC4).
- [x] Converge against the focused switch, authority, recovery and provider-outage cases on both adapters (AC1–AC4). [Results](converge.md)
