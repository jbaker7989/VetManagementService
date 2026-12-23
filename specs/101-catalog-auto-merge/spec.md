# #101: Catalog auto-merge safety gates

As a repository owner, I want refresh PRs to merge automatically only when
catalog gates and required CI protection are present, with a permanent audit trail.

Acceptance criteria:
1. K2 evaluates removed plus withdrawn against the old count (>5%), new count
   (<500), K1 source disagreements, and importer unparseable counts above thresholds.
2. Missing K1 fields fail closed. Malformed safety inputs also fail closed.
   Coordinator contract update (msg_976dcb087c65): any importer status other than
   `ok` or absent-with-counts also trips source disagreement; disabled Green Book
   uses `Green Book cross-check disabled: <reason>`.
3. CLI persists gate results, prints Markdown and sets GITHUB_OUTPUT pass=true|false.
4. Publishing includes gate results and a diff artifact/run link in the PR body.
5. Tripped gates or missing repository protection label/comment the PR and never
   enable auto-merge. Clean gates with required CI enable --auto --merge only.
6. Dry runs perform no publishing/label/comment/merge writes.
7. Owner setup commands and the label-text limitation are documented, never executed.

Clarify: K1 fields belong to #97; tests use fixture diffs. REFRESH_APP_* names and
docs/devops/catalog-refresh.md supersede the older issue spelling. Actual CI jobs
are test, eval and docker; require all three, rather than the issue's example browser.
