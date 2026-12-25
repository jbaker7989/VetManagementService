# Plan
Use existing BigInt decimal arithmetic to compare candidates without rounding at tolerance boundaries. For a fixed dose, inspect neighboring permitted counts for each strength; rank by exact absolute error, then fewer tablets, then lower strength. For a range retain fewest tablets and exact bounds. Return a numeric suggestion or a closed reason object. Attach these deterministic results through the existing UI contract and render with a card-only text helper.

Validate module-load configuration, document the policy in the runbook and README, and append the default to .env.example without reading any environment files. Add unit tests of arithmetic/configuration, integration tests through attachDoses and the real catalog, HTTP consultation coverage, and a Chrome card test. Run tests before implementation, then all required suites with bounded concurrency if needed.

## Checklist / analyze
Requirements map to tests in tasks.md. No new dependencies, routes or storage writes. Existing tablet tests will adopt the explicit refusal object; range invariants remain tested. Percentages round only for display; exact absolute error ranks candidates.


## Review correction: total labelled maximums
Parse total-mg maximum clauses separately from per-weight mg/kg and mg/lb wording. Use the lowest parsed total as an exact hard cap. For fixed labels, inspect the greatest count under that cap as well as the target's neighbors, so an acceptable lower dose is not missed. Track cap-blocked candidates separately from tolerance failures; return labeled-maximum only when a total maximum prevents selection (or a stated total-mg maximum cannot be parsed safely). Validate the new closed refusal reason at the UI contract boundary and display it on the card. Keep unsupported dose-quote arithmetic manual-only.

Unit coverage distinguishes all four requested per-weight spellings and tests cap boundaries, a lower-than-nearest count, a target above a blocking cap, multiple caps and unrelated refusals. Integration coverage exercises attachDoses with catalog sections; Chrome end-to-end coverage checks the displayed reason. Rerun npm test, both replays and the affected browser file.
