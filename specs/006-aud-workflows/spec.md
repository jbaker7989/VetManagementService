# #17 Agent, MCP and background tracing

Issue https://github.com/jbaker7989/VetManagementService/issues/17

- AC1: Link initiation/tool start/outcome/proposal/decision/committed change through trusted run and causation IDs.
- AC2: Capture real MCP outcomes durably without protocol stdout interference and background/recovery/delivery boundaries with explicit principals.
- AC3: Exercise approval/rejection/expiry/cancellation/failure/partial delivery without real LLM credentials.

Normative acceptance, interfaces, error paths, concurrency/retry, migration/rollback, resource/redaction limits, observability and required test matrix: docs/product/02-planning-and-alignment/cycle-2-audit-development-plan.md. Read constitution first.
