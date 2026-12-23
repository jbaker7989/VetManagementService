# Plan

Implement pure evaluateGates and Markdown rendering, a file/output CLI, then
refresh-cycle auto-merge using injected gh and fail-closed repository inspection.
Accept legacy main protection or active main rules requiring PRs and all CI jobs.
Recompute gates at the merge boundary; do not trust stored gate results.
Workflow evaluates before publishing, uploads diagnostics, publishes the report
and artifact link, and applies safety policy after publishing with the App token.
Document owner-only setup; no new HTTP routes, GitHub settings or real write calls.

Checklist/analyze: each AC has tests in catalog-gates.test.js, including unit
thresholds, real filesystem integration and executable CLI end-to-end coverage.
Preserve refresh scheduling, existing dry runs, and existing publish test contract.
