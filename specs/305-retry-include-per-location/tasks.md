# Tasks for #305

- [x] Reproduce the two-location outcomes on `r29/plan`.
- [x] Specify AC1 and AC2, document clarifications, and check coverage.
- [x] Commit and record failing unit, integration and end-to-end tests.
- [x] Replace the global include count with a location-scoped check.
- [x] Run the same tests, awk compatibility checks, audit gate and diff check. Record results in `evidence/` and `converge.md`.

| AC | Unit | Integration | End-to-end |
| --- | --- | --- | --- |
| AC1 | One include per location succeeds. Missing and misplaced includes fail. Nested scopes and quoted braces are handled. | CRLF and multiline configs through the real shell, nested locations and a URI suffix. | Running Compose proxy has the managed policy in both base locations and the control listener. An uncovered location prevents startup. |
| AC2 | Two proxying locations with one and two includes identify the duplicate. | Two-location input with a duplicate fails with that location's diagnostic. | A duplicate among two proxying locations stops the Compose proxy before nginx starts. |
