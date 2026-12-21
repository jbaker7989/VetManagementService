# Scheduled FDA catalog refresh

The FDA catalog refresh workflow runs on main at 06:00 America/New_York on January 1–8 (11:00 UTC) and July 1–8 (10:00 UTC). Days 2–8 retry the same cycle. Scheduled Actions can be delayed by GitHub. A cycle completes when main's catalog-manifest.json has that catalogVersion or a newer one, or an open PR targets main from catalog/refresh-YYYY-MM. One concurrency group serializes runs; completed cycles skip installation, building and publishing.

The workflow builds with Node 24, stamps the manifest catalogVersion with the refresh cycle, runs npm test, and commits catalog outputs and labels under agent-home/rx to the cycle branch. Source asOf dates remain the actual FDA publication dates, which can be in the prior month; the cycle version ensures a merged PR still suppresses retries. The PR body is catalog-diff.md and its title lists source asOf dates. It publishes even when drug content is unchanged. The clinic server makes no outbound requests. Diff JSON and build/test logs are uploaded with 400-day retention; configure the repository/organization artifact retention limit to permit 400 days (GitHub's allowed maximum depends on repository visibility and policy).

## Owner setup (#101)

Create and install a dedicated GitHub App on this repository, with repository contents read/write, pull requests read/write, issues read/write and metadata read. Store the App ID as repository variable REFRESH_APP_ID and a generated private key as Actions secret REFRESH_APP_PRIVATE_KEY. Ensure repository rules allow this App to push catalog branches and create PRs, and that the P1 issue label exists. The workflow requests an installation token using actions/create-github-app-token; checkout credentials are disabled and gh configures Git with that same App token. Missing configuration fails explicitly with no alternate write token. App-authored PRs should trigger ci.yml; verify this after setup.

## Manual dry run

In Actions, select FDA catalog refresh → Run workflow, select the workflow branch, set cycle to e.g. 2027-07 and dry-run to true. The workflow checks out main, builds/tests even if that cycle already completed, and uploads the diff/log without pushing, opening PRs or filing failure issues. The App configuration is required even for dry runs because the cycle check reads PRs. Use the intended cycle for normal publishing: a manual cycle becomes the manifest version, while source asOf dates remain unchanged.

For local fixture checks, use `node scripts/build-catalog.js --from <fixture-directory> --as-of YYYY-MM-DD --out <temporary-directory>`; this avoids FDA network requests and modifying the bundled catalog. Status can be inspected with `node scripts/refresh-cycle.js status --cycle 2027-07`; it needs gh read access. The date-sensitive command accepts `--date 2027-07-08T10:00:00Z` for deterministic final-retry checks.

## Failure handling

Earlier failures remain red in Actions. On January/July 8 in Eastern time, a failed non-dry run searches all issues for the exact title FDA catalog refresh YYYY-MM failed, then creates a P1 issue or comments on the matching issue (including a closed one). The body contains source/stage, the tail of the build/test error log and the run URL. Concurrency prevents simultaneous duplicate creation. A missing/invalid App token cannot file an issue; inspect Actions and repair #101 configuration. Live final-day failure reporting and App-triggered CI require owner verification; local tests fake the gh boundary and never write to GitHub.
