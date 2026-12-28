# Tasks

- AC1 unit: additive SQL, every destructive statement and reviewed contracts. E2E: rejected destructive synthetic migration and a successful rolling expansion.
- AC2 E2E: run the same gate for legacy and bridge-enabled refs, with real PostgreSQL. Check that out-of-range bridge readers and destructive migrations fail.
- AC3 unit: release ordering and invalid versions. Integration: N writes and reads with N+1 applied, incompatible floor refusal and checksum verification. E2E: rolling expansion under traffic.
- Capture red and green tests, targeted regression counts, audit and branch whitespace check.
