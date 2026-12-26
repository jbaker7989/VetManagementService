# Converge: #151 Detect same-millisecond edits at approval

## AC → test (all pass on SQLite and PostgreSQL 16; evidence/green.log)
| AC | Unit (`test/stale-proposal-seq-unit.test.js`) | Integration (`test/stale-proposal-seq-integration.test.js`, per adapter) | End-to-end (`test/stale-proposal-seq-e2e.test.js`) |
|---|---|---|---|
| AC1 (I-1) capture and compare revision seq; patient, visit and composite targets; append-only rule; newer record and audit intact | "an update proposal records revisionSeq from the same versioned read", "the store reads a record and its revision sequence together", "the store compares revisionSeq…", "an append-only visit proposal still skips the comparison" | "AC1 a patient proposal conflicts when another live store saves in the same millisecond", "AC1 the bulk upload row check also catches a same-millisecond edit", "AC1 a whole-state restore in the same millisecond makes a pending proposal conflict" | "AC1/AC3 a same-millisecond staff edit makes an MCP visit proposal conflict over HTTP" (409 `conflict`, newer value unchanged, exactly one `failed` terminal, a second approve changes nothing), "AC1 … no edit in between is approved over HTTP" |
| AC2 (I-2) `updatedAt` fallback for legacy rows; pre-sequence records; additive on-disk change; restarts | "the store compares revisionSeq, accepts the legacy updatedAt-only shape and refuses a malformed sequence", "a never-revised record has sequence 0" | "AC2 a legacy pending row (updatedAt only) survives a restart and still compares by updatedAt", "AC2 a new-shape pending row survives a restart…", "(SQLite) AC2 a record seeded before the revision log is versioned as sequence 0…" | — |
| AC3 (I-3) frozen clock, two edits, stale approval conflicts, both authorities | "the store compares revisionSeq…" (frozen clock) | "AC3 two visit saves in one frozen millisecond, then the proposal based on the first conflicts" (SQLite and PostgreSQL) | "AC1/AC3 …" (frozen server clock) |

Supporting changes to existing tests: `test/storage-contract/authority.test.js` (port inventory, plus `latestRevisionSeq` semantics including restore and legacy rows, on both adapters), `test/batch138142-grants-integration.test.js` (the last migration is now 006), `test/public-error-tool-wrapper.test.js` (#87 F3 stubs `findVersion` as well as `findPatient`, because the gate now reads through `findVersion`).

## Red → green
- evidence/red.log, run 1: before any implementation, 18 tests failed. The same-millisecond approvals were accepted ("Missing expected rejection", HTTP `200 !== 409`), and `findVersion` and `latestRevisionSeq` were missing.
- evidence/red.log, run 2 (coordinator review msg_0ec4d472f7e9): with the restore half of `latestRevisionSeq` removed, the restore regression and the contract check failed on both adapters.
- evidence/green.log: 20/20 new tests and 155/155 targeted regressions. Full `npm test` with PostgreSQL: 1581/1582. Without PostgreSQL: 1473 pass, 0 fail, 30 skipped.

## Decisions and notes
- The version is per record: the `max(seq)` of the record's own revisions and of whole-state restores (`kind = 'restore'`, no collection or record id). Using `maxRevisionSeq()` would make every pending proposal stale on any unrelated save.
- `updatedAt` is still compared when `revisionSeq` is present, so the check is never weaker than #34. Legacy rows compare by `updatedAt` only.
- A malformed `revisionSeq` (negative, fractional, string, null or unsafe) is refused with `Invalid baseVersion` and is never ignored.
- The MA-15 digest base and the #88 create match do not depend on time and are unchanged. The append-only skip is unchanged; a mixed proposal still conflicts.
- The on-disk change is additive. It adds index `revisions_record (collection, record_id, seq)`: SQLite through `CREATE INDEX IF NOT EXISTS` on open, PostgreSQL through migration `006-revision-record-index.sql`. Both query halves use the index (plans are in green.log).
- The gate and intake fall back to the #34 read when a store has no `findVersion` (injected doubles). New-record proposals keep their previous no-read path (no extra await), which some queue-timing tests rely on.

## Integration notes
- If #186 or #179 also adds PostgreSQL migration `006-*`, renumber this one to the next free number and update `test/batch138142-grants-integration.test.js`.
- OBS-01 adds `proposedAt` to the persisted approval action. It sits next to `baseVersion.revisionSeq` and does not conflict; keep both.
- The full PostgreSQL run had one failure: `test/durable-state-integration.test.js` "two processes cannot both settle one proposal; expiry is recorded once by the sweep". It is intermittent on the untouched base 57f4870 too (2 of 5 runs failed there, 2 of 5 here). It is the #217 wall-clock flake, and this story does not touch that file.

## Unresolved criteria
None.
