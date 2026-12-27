# Consistency analysis

| Criterion | Plan and tasks | Verification |
| --- | --- | --- |
| AC1 | Central diagnostic format and trusted correlation at callers | Unit metadata allowlist and adversarial exception values. Both kinds of process output checked end to end. |
| AC2 | Client and audit contracts stay at their existing boundaries | Exact error output and durable failure field snapshots, plus review of formatter callers and adjacent loggers. |
| AC3 | Regression coverage at all three levels | Formatter in isolation, SDK tool and real SQLite transactions, HTTP and MCP child processes. |
