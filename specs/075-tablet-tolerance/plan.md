# Plan
Use existing BigInt decimal arithmetic to compare candidates without rounding at tolerance boundaries. For a fixed dose, inspect neighboring permitted counts for each strength; rank by exact absolute error, then fewer tablets, then lower strength. For a range retain fewest tablets and exact bounds. Return a numeric suggestion or a closed reason object. Attach these deterministic results through the existing UI contract and render with a card-only text helper.

Validate module-load configuration, document the policy in the runbook and README, and append the default to .env.example without reading any environment files. Add unit tests of arithmetic/configuration, integration tests through attachDoses and the real catalog, HTTP consultation coverage, and a Chrome card test. Run tests before implementation, then all required suites with bounded concurrency if needed.

## Checklist / analyze
Requirements map to tests in tasks.md. No new dependencies, routes or storage writes. Existing tablet tests will adopt the explicit refusal object; range invariants remain tested. Percentages round only for display; exact absolute error ranks candidates.
