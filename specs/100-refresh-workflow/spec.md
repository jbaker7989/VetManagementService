# #100 Scheduled FDA catalog refresh

Issue: https://github.com/jbaker7989/VetManagementService/issues/100
Binding plan: round 2, section 4; no application code changes.

1. Run at 06:00 Eastern on January/July 1–8, with daily retries and one concurrency group.
2. Skip a completed cycle using main's manifest catalogVersion or an open refresh PR.
3. Allow manual cycle selection and a dry run that builds/tests/diffs without writes.
4. Build and test before committing catalog outputs and labels to a cycle branch; open/update a PR even for unchanged drug content. Preserve diff JSON and logs for 400 days.
5. Use only the configured refresh GitHub App for writes; missing configuration fails clearly.
6. A final-retry failure opens one P1 issue or comments on the existing issue, including source, error and run URL.

Clarify: dates use America/New_York; explicit cycles accept valid YYYY-MM months. A newer main catalog also completes an older cycle. Dry runs ignore completion to allow inspecting a rebuild, and never publish or file an issue. A manual dry run executes the workflow from the selected branch but checks out main as required by the binding plan.
