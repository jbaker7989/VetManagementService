# Plan and analysis

Read constitution, round 2 section 3 and shared K2, and issue #50 before planning.
Parse numbered substance entries inside schedule sections, excluding exception
prose; use reviewed overrides for chemical aliases. The most restrictive matched
schedule wins for combinations. Do not infer concentration-based exemptions.

Apply the DEA source after merging FDA sources and before staging artifacts.
Regenerate from the current catalog without fetching parts 520–529 or changing
their text/date. Keep the trimmed raw DEA XML and hash in provenance.

Use trusted catalog lookup for store preflight and save gates; medications in
visit updates are appended new entries, so gate only input entries. Attach trusted
schedule metadata in attachDoses, then render an accessible badge/explanation.

Scope expansion approved by coordinator msg_648c13867224: lib/rx/uiContracts.js
attachDoses and lib/store.js applyVisit/imports/shared gate helper.

Clarify: no MA-09 bypass exists yet; caller-provided DEA fields cannot authorize
a write. Legacy medication history is never scanned during unrelated updates.
Checklist/analyze: AC1/2 parser and build tests; AC3 browser and HTTP metadata;
AC4 real SQLite preflight/save tests; AC5 legacy-record integration test.
