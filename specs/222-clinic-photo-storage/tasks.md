# Tasks and test map

- [x] Verify #221 merge, #133 foundation and constitution.
- [x] Record red and green for `test/patient-photos-unit.test.js` (AC1, AC4) with invalid metadata and payloads, exact limits, SHA-256, digest mismatch and immutable input copies.
- [x] Implement both adapters and `test/patient-photos-integration.test.js` (AC1–AC4, AC6) for clinic boundaries, concurrent deduplication, transaction failures, retry, migration and reopen.
- [x] Implement snapshot coherence and `test/patient-photos-e2e.test.js` (AC2, AC3, AC5, AC6) for authenticated store attachment, hash-only backup, restore, invalid refs and missing/corrupt bytes, with a filesystem-write check.
- [x] Run the full storage guard and record the result and digest impact in convergence.
