# Clarifications for #294

1. **No cause at all, not a redacted one.** A sanitised copy of the `SyntaxError` would still carry a stack and invite later callers to rely on it. The refusal keeps only `position` (spec R2).
2. **Position only when V8 gives it.** The token form of V8's message has no position, and computing one would need a second JSON scanner. AC1 says "at most", so that form keeps `{ file }` only.
3. **The validator path drops its cause too.** Its messages are fixed strings (`lib/storedRecords.js`) and are already the refusal's message, so the cause added only a stack. It is dropped so no `LEGACY_INVALID` has a cause.
4. **Other causes, reviewed and kept** (they never carry source contents):
   - `markerInvalid(error)` in `readClinicMarker`: the cause is only an `lstat` error (code, syscall, path). An invalid marker's value is refused with no cause.
   - `HistorySourceRefusal` and `scanHistoryFile`: closed codes and file-system errors only. The #21 row classifier (`lib/legacyHistoryImport.js`) catches `JSON.parse` errors and keeps only a closed reason code.
   - `scripts/migrate-legacy-json.js` creates no causes and prints only closed codes.
5. **Exported parsers.** `parseCollection` and `parseChanges` are exported, unchanged, in a separate prep commit (941f9d0) so the unit tests can call them on in-memory bytes and the red tests fail on behaviour. `parseChanges` gains an optional `file` argument (default `changes.jsonl`) for its position.
6. **No behaviour-digest inputs change.** PostgreSQL is not needed: the parsers run before any authority is chosen.
