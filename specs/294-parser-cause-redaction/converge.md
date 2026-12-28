# Converge for #294

| AC | Requirement | Unit (`test/legacy-parser-cause-294-unit.test.js`) | Integration (`test/legacy-parser-cause-294-integration.test.js`) | End to end (`test/legacy-parser-cause-294-e2e.test.js`) |
| --- | --- | --- | --- | --- |
| AC1 | R1, R2, R3 | `parseCollection` (patients, visits) has no cause; a positioned error keeps `{ file, offset, line, column }` as numbers; position text inside a quoted snippet is ignored; `parseChanges` keeps `{ file, line }` for a bad and an id-less entry, counting blank lines | each bad source through `readLegacyStorage` has no cause, and the change logs keep `{ file, line: 2 }`; a positioned `visits.json` error through `readLegacySource` keeps file, line and column only | the migrate command refuses each bad source with `SOURCE_INVALID`; an uncaught refusal printed by Node has no parser text |
| AC2 | R4, R5 | `util.inspect(err, { depth: Infinity, showHidden: true })`, `JSON.stringify(err)` and the stack hold no canary for both parsers, truncated input and the validator path | the same views plus `%o` hold no canary, fixture value or path for each source, an invalid marker and in-process `migrateLegacyJson` (which creates no database) | stdout and stderr of `--json`, plain and `--dry-run` runs hold no canary, fixture value, path or clinic id, exit 2; Node's uncaught print holds no canary |

## Evidence

- `evidence/repro.log`: on `r24/plan`, the canary is in `err.cause.message` and `util.inspect(err)` for `patients.json`, `visits.json` and `backups/changes.jsonl`.
- `evidence/red.log` (commit `test: red tests for #294`, c811509, over the export-only prep commit 941f9d0): 10 tests, 1 pass, 9 fail. Every failure is the parser cause: a canary or parser text in the error, or a `cause` where none is expected. The passing test is the migrate command's e2e, which is regression coverage, since the command already printed only closed codes.
- `evidence/green.log`: 10 of 10 pass after the fix, and the reproduction script no longer finds the canary.
- `evidence/gates.log`: 10 of 10 new tests; 134 of 137 existing tests of the touched modules pass, with 0 failures and 3 PostgreSQL skips; the audit gate passes; `git diff --check` is clean.

## Analysis

- **Other causes** (clarify 4): `markerInvalid` keeps an `lstat` error (a path, no contents). The history scan and the #21 classifier keep closed codes only. The migrate command creates no causes. All three are recorded as safe and unchanged.
- **Position coverage:** V8's token form has no position, so those refusals keep `{ file }` only (clarify 2).
- **Behaviour-digest inputs:** none changed. **Outside the area:** none. Only `lib/storage/legacyImport.js` (`legacyInvalid`, `parsePosition`, `parseCollection`, `parseChanges` and their call) and the new tests and spec changed. #293's staging and retention helpers are untouched.

## Findings not fixed

- **Low:** `StorageError` causes in general (`storageUnavailable` and others in `lib/storage/errors.js`) keep raw driver errors privately by convention. Those can hold paths or connection details but not legacy source text. That is outside #294.
