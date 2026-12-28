# Plan #93

- Branch `r20/93-visit-history-date` from `r20/plan` at `702a9a6`.
- Add a pure `visitHistoryDateLabel` helper to `public/history.js`, the existing history utility module. Use it for the first part of each visit history entry in `public/app.js`.
- Reproduce in Chrome as staff with `auditRead`, then run the isolated helper and SQLite-backed HTTP tests before implementation.
- Run the new tests and existing Node tests for both changed modules, the dependency audit gate, and the branch whitespace check. Run only the new browser file.
