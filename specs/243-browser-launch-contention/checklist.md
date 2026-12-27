# Requirements checklist: #243

- [x] Every issue criterion (I1–I3) maps to a plan criterion (AC1–AC4) and at least one test or evidence item (tasks.md).
- [x] The cause is reproduced by an automated test through the real launcher before the fix (AC1).
- [x] The fix is deterministic (fixed number of Chrome launches) and does not depend on a raised timeout or a retry (AC2, AC3).
- [x] Test isolation is kept: each page gets a fresh browser context; no state is shared between tests.
- [x] Failure attribution: a page timeout names URL, budget and limit; a Chrome crash rejects pending pages.
- [x] Cleanup: no Chrome left after normal teardown, page timeout, or runner exit.
- [x] Edges from the plan: process cleanup after timeout, port/profile collisions (`--remote-debugging-port=0`, one temporary profile), macOS startup pressure, hung dump, retries masking failure, failure attribution.
- [x] Synthetic data only; no production code changes.
- [x] Unit, integration and E2E tests listed in tasks.md before implementation.
