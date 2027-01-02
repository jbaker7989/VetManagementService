# Implementation plan

1. Reproduce the original failure with an actual mode-0300 destination on the round plan base. Bypass the sweep in a separate probe to identify the later retention failure.
2. Make the sweep report a closed incomplete result for the three approved scan errors. Preserve unexpected errors and classify all candidates before removing any.
3. Pass the closed result through the CLI's normal and refusal responses. Retention probes directory-open permission before creating staging copies, and still uses the existing sync and cleanup protocol after mutation.
4. Verify unit behavior, a real SQLite destination, and npm text and JSON output. Rerun the import, staging, retention, history, and storage regression tests with the audit and diff gates.
