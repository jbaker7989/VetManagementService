# Find eligible agent jobs beyond the first claim page

[GitHub #340](https://github.com/jbaker7989/VetManagementService/issues/340) was open at the live issue check, with the body last updated 2026-12-30T02:35:54Z. The story base is the remediation plan commit `a0219e537af959d9d4b8be30bc8cf96654fa99a0`, based on the six-story evidence tip `9fd706e7b56f15c12a7b93d98a5a380bb13633a6`. It contains the reproduced candidate `995896e2cad641134b263c9e0e2dcca3c3d5d401` and #261's authority keyset paging contract.

## Reproduction

Put 10,000 open jobs in insertion order with held states or future deadlines, followed by a due job. On either authority, the pre-fix claim reads the default capped page and returns null. The next worker pass sees the same prefix, leaving the later job queued.

## Live acceptance criteria

- AC1: Claiming continues across capped pages, or uses an equivalent bounded datastore strategy that finds an eligible job without starvation.
- AC2: Unit coverage reproduces the 10,000-row page boundary and verifies that a due job after nonclaimable rows is claimed.
- AC3: Real SQLite and PostgreSQL integration tests verify forward progress across the page boundary and preserve single-claim fencing under concurrent workers.
- AC4: A normal worker-entry end-to-end test proves an eligible job after more than 10,000 held/not-due jobs runs without advancing the clock or draining the earlier backlog.
- AC5: Preserve bounded datastore work per page, stable ordering, expired-lease recovery, clinic switch admission, and no duplicate proposal or attempt audit.

## Clarifications

- AC1, AC2, AC5: Start at sequence zero and request at most 1,000 rows per page. Follow the last sequence even on a short capped page. An empty page ends discovery. A non-integer, missing or non-advancing sequence fails the write transaction.
- AC3, AC5: Keep page reads and reservation under one authority write lock using its decision time for every row. The scan yields the writer at claim, exhaustion or failure. Competing owner changes and insertion serialize with the scan. Each new invocation starts at zero against the then-current queue. Admission after reservation still follows the current clinic switch.
- AC4: On real SQLite, staff approve a visit close through the OIDC-authenticated HTTP queue and read the resulting job and draft through HTTP after the normal worker entry. An independent reader checks the 10,001 earlier rows.
