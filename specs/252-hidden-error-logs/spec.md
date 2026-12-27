# Hidden tool and workflow errors (#252)

As a clinic operator, I want failure diagnostics to omit clinical values too, so forwarding service stderr has the same privacy guarantees as forwarding tool-call logs.

## Acceptance criteria

- **AC1.** For hidden errors, service diagnostics use approved metadata only, retaining the reason category, relevant operation and safe correlation information. Clinical values, internal URLs and connection details embedded in exception text stay out of stdout and stderr.
- **AC2.** Preserve the existing client-safe responses and authorized durable error records. Review each chat, intake, approval and MCP use of the shared formatter.
- **AC3.** Verify the formatter with unit coverage, inject a representative error through a real tool or storage boundary for integration coverage, and capture output from a running service for end-to-end coverage.
