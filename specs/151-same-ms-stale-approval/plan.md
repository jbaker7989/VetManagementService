# Plan: #151

## Design
1. **Port.** Add the transaction operation `latestRevisionSeq(collection, recordId) -> integer` (0 when there are none) to `AUTHORITY_TX_METHODS` and to both adapters. It returns `max(seq)` over the record's own revisions and over whole-state restores. Both halves are served by the new `revisions_record (collection, record_id, seq)` index. The PostgreSQL 16 and SQLite plans are in `evidence/green.log`.
2. **Store.**
   - `findVersion(collection, { id } | { name, ownerName })` returns `{ record, revisionSeq } | null`. It reads both values in one `authority.read`.
   - `trustedBaseVersion` accepts an optional `revisionSeq`, which must be a non-negative safe integer and is refused otherwise. It applies only to the plain update shape. The digest and create shapes are unchanged.
   - `commitChangeIn` keeps the order: the version check comes first and the append-only skip is unchanged. A conflict is raised when `updatedAt` differs, or when `revisionSeq` is present and `latestRevisionSeq(collection, id)` differs. The check runs in the same write transaction, so a conflict commits nothing.
3. **Approval gate.** `propose` reads through `store.findVersion` when it is available. `baseVersionOf` adds `revisionSeq` to the plain update shape. Durable rows store it through `durableAction`. Hydrated legacy rows have no `revisionSeq` and compare by `updatedAt` (AC2).
4. **Bulk upload.** `applyRow` reads `current` through `findVersion` and includes `revisionSeq` in its base.
5. **Migration.** `lib/storage/migrations/pg/006-revision-record-index.sql`, and a SQLite `CREATE INDEX IF NOT EXISTS` in the opening schema.

## Interfaces
- `baseVersion` (new): `{ collection, id, updatedAt, revisionSeq }`. Legacy: `{ collection, id, updatedAt }`.
- Conflict surface: unchanged (`ProposalConflictError`, HTTP 409 `code: conflict`, MCP status `conflict`, and the `approval.conflict` audit event).

## Integration notes
- Codex integrates #179 before #151. If #179 also adds PostgreSQL migration `006-*`, renumber this one to the next free number. The checksum covers only the file content.
- #217 owns `test/durable-state-*.test.js`. The restart tests for this story are in `test/stale-proposal-seq-integration.test.js`.

## Checklist and analysis
- Every AC maps to at least one test at each level it lists (tasks.md). The artifacts were cross-checked: the issue ACs I-1 to I-3, the plan ACs AC1 to AC3, the design steps and the tests agree. There are no orphan tasks and no unmapped AC.
- Constitution I–III: spec, clarify, plan, tasks and converge are present. Tests were written first with red evidence. There are three new test files at three levels.
