# #300 Isolate tool anomaly windows without sessions

[Issue #300](https://github.com/jbaker7989/VetManagementService/issues/300) · Round 28, item 2

A caller that reports tool diagnostics without a session should contribute to its own anomaly window. An operator must be able to scrape the tracker without exposing session or actor identifiers.

On plan base `993d9ed`, two different synthetic sessionless callers performed 10 and 11 reads respectively. Their 21 combined reads produced one false `bulk_reads` alert. See `evidence/reproduction.log`.

## Acceptance criteria

- **AC1.** Sessionless calls are keyed by source and actor, or are never counted together.
- **AC2.** No session or actor value appears in a metric label.
- **AC3.** Unit, integration and e2e coverage.
