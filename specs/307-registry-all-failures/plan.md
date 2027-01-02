# Plan for #307

- Reproduce the startup failure on the plan base using one malformed JSON file and one definition with an unknown tool. Exercise the HTTP and MCP entry points in a copy with a synthetic agent home.
- Leave definition validation and the existing closed reasons in place. Collect the reviewed errors as the registry visits each entry. Retain at most 20 and count additional failures.
- Run cross-file validation only with a complete set of locally valid definitions. Attribute duplicate contexts to the later claimant and validate callees against the complete set.
- Return the original error for one failure. For multiple failures, throw an aggregate registry error with sanitized `{ file, reason, at }` records and an omitted count. Send each diagnostic through the existing startup logger before exit 1.
- Run the changed test file, the registry regression tests, and the existing modules' direct consumers covered on the previous round. Run the audit gate and range diff check.

| AC | Unit | Integration | End-to-end |
| --- | --- | --- | --- |
| AC1 | Mock directory entries to test order, count, truncation, exact single output, and directory refusal | Load synthetic on-disk files with malformed definitions and cross-file reference failures | Assert exact value-free output and exit 1 for both server entry points |
| AC2 | Check that a second invalid entry is included in the aggregate | Load two malformed files and assert both structured failures | Start both entry points with the same two malformed files and assert exactly two diagnostics and exit 1 |
