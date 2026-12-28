# Plan for #294

## Change

Only `lib/storage/legacyImport.js`, in `legacyInvalid`, `parseCollection`, `parseChanges` and the `readLegacyStorage` call to `parseChanges`:
- `legacyInvalid(message, position)` builds the `StorageError` with no cause and sets `position` when given.
- `parsePosition(file, error, text)` reads the offset from the anchored suffix ` in JSON at position N (line L column C)` of V8's message, checks it is a safe integer within the text, and computes the 1-based line and column from the text. Otherwise it returns `{ file }`.
- `parseCollection` passes `parsePosition(`${name}.json`, …)`, and the validator path passes the validator's message with no cause.
- `parseChanges(bytes, file)` keeps the original line index, so blank lines still count, and refuses with `{ file, line }`.

No change to `StorageError`, the migrate command, staging or retention (#293's area).

## Tests

| Level | File | What it proves |
| --- | --- | --- |
| Unit | `test/legacy-parser-cause-294-unit.test.js` | each parser and the validator path: no cause, no canary or parser text in full-depth inspect, JSON or stack; numeric position; a fake position inside quoted text is ignored |
| Integration | `test/legacy-parser-cause-294-integration.test.js` | `readLegacyStorage` and `readLegacySource` on real files for each source; an invalid marker; in-process `migrateLegacyJson` creates nothing and its error is value-free |
| End to end | `test/legacy-parser-cause-294-e2e.test.js` | `npm run migrate:legacy-json` (`--json`, plain, `--dry-run`) exits 2 with `SOURCE_INVALID` and no canary; a Node process with an uncaught refusal prints no source text |

## Gates

The new tests, the existing tests of every module that imports `lib/storage/legacyImport.js`, `scripts/migrate-legacy-json.js` or `test/helpers/legacyJson.js`, `node scripts/audit-gate.js`, and `git diff --check r24/plan...HEAD`.
