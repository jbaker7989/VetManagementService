# Plan

Follow section 1 shared rules and section 2 of the supplied plan-issues-29-30-32.md.
Write and run failing unit/integration/browser tests first. In buildDiff, transform only visit costs,
always include the costs preview and derived total when costs are supplied, attach applicable notes,
and filter derived rows from workflow.proposal.fields. Use the existing billing helpers unchanged.
Render escaped nested line-item tables and calculated badges/notes with existing style variables.
Run focused tests, npm test, and npm run test:browser with installed Chrome; record counts and AC mapping.
No Docker gate is named for #32. Commit locally with Refs #32; coordinator handles push/review.
