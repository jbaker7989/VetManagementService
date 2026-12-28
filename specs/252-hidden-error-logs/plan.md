# Implementation plan

1. Reproduce the chat NDJSON error through the real HTTP process with a synthetic session adapter. Capture stdout and stderr and record the failure.
2. Pin the client error events, responses and durable outcome fields. Drive real SQLite and the model tool executor in integration coverage and real HTTP and MCP processes in end-to-end coverage.
3. Keep the formatter's existing client visibility and reason classification. Construct hidden log lines from a trusted operation, a closed reason, reviewed error codes and classes, and a generated correlation UUID where available.
4. Pass correlation at the chat, intake, approval, tool and MCP boundaries. Audit other exception loggers and document what operators can use to correlate failures.
5. Run the red/green suite and the round 19 gates. Record commands, counts and deviations.
