# #294 Legacy import errors keep parser text as their cause

**Issue:** [#294](https://github.com/jbaker7989/VetManagementService/issues/294) (P2, 1 point). Found in round 21 validation, finding V6 (#250 follow-up).
**Branch:** `r24/294-parser-cause-redaction`, from `r24/plan` (1c6fd50).

## Story

As an operator importing a legacy clinic, I want a refused source to be reported without any of its contents, so a log of the error can never hold patient data.

## Acceptance criteria (verbatim)

- **AC1:** `parseCollection` and `parseChanges` keep at most the parser's position, not its message.
- **AC2:** a unit test checks that `util.inspect` of the error contains no fixture value.

## Reproduction on `r24/plan`

`readLegacyStorage` on a temporary source whose `patients.json`, `visits.json` or `backups/changes.jsonl` holds a synthetic canary `Zq7x` as an unquoted value. Each refusal is `LEGACY_INVALID` with a generic message, but its `cause` is the `SyntaxError` from `JSON.parse`, whose message is `Unexpected token 'Z', ..."1","name":Zq7x}]" is not valid JSON`. The canary is in `err.cause.message` and in `util.inspect(err)` for all three sources (`evidence/repro.log`). The issue's mechanism reproduces as stated.

V8 has two message forms. The positioned form (`Expected ',' or '}' after property value in JSON at position 26 (line 1 column 27)`) quotes no source. The token form quotes up to about ten characters on each side of the bad token, or the whole input when it is short, and has no position.

Today the migrate command prints only closed codes, so nothing reaches stdout or stderr. A caller that logs the error, or Node printing an uncaught one (which includes `[cause]`), would print the quoted text. The red e2e test shows the second case.

## Requirements

- **R1 (AC1).** `LEGACY_INVALID` refusals from `parseCollection` and `parseChanges` carry no `cause`.
- **R2 (AC1).** A refusal keeps at most a `position`: the fixed source file name plus numbers. For a collection, `{ file, offset, line, column }` when V8 gives a position, else `{ file }`. For a change log, `{ file, line }`, the 1-based line in that file.
- **R3 (AC1).** The offset is read only from V8's anchored ` in JSON at position N` suffix, so text quoted from the source is never taken as a position. Line and column are computed from the parsed text.
- **R4 (AC2).** `util.inspect(err, { depth: Infinity })`, `JSON.stringify(err)` and the stack hold no fixture value, for each parser and for the validator path.
- **R5.** The migrate command still refuses with exit 2 and `SOURCE_INVALID`, and its output carries no fixture value.
