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

## Auto-merge and repository setup

The workflow evaluates `scripts/catalog-gates.js --diff agent-home/rx/catalog-diff.json`
before publishing. Its Markdown report is included in the PR body and the results
are saved as `gates` in the committed JSON diff. A dedicated diff artifact is uploaded
before publishing; the PR body and merge commit link to it. The committed diff and
PR body remain the audit record after the artifact expires (400 days, subject to
repository policy).

The gates block when removed **plus withdrawn** exceeds 5% of the old count,
when the new count is below 500, when either source disagrees, or when any
importer's unparseable count exceeds its threshold. Exactly 5% and exactly 500
pass. Change `MIN_CATALOG_DRUGS` in the workflow to configure the floor consistently
at evaluation, publication and merge. Missing cross-check/importer fields or
malformed counts fail closed. Longstanding one-source rows in `crossCheck` are
reported without tripping a gate. An importer with a status other than `ok` (or
absent status with valid counts) trips source disagreement. In particular, while
the Green Book source is disabled, **every refresh requires review**; an empty
disagreement array does not mean the cross-check ran.

A blocked PR gets `catalog-needs-review` (created if necessary) and a gate-report
comment. If auto-merge was enabled previously, it is disabled first. A clean diff
is re-evaluated after publishing, then the workflow reads `allow_auto_merge` and
main's required PR/check rules. Missing settings, missing required checks or an
unreadable API response produce the label and the comment
`repository not set up for auto-merge (#101)`. Only verified setup enables
`gh pr merge --auto --merge`, using the refresh App token. There is no direct or
administrator merge fallback. Failed or pending required CI checks therefore
leave the PR unmerged. Dry runs upload reports but skip all publish, label,
comment and merge writes.

**Owner actions only: the commands below are instructions, not setup performed by
the development worker.** Create a GitHub App named `vet-catalog-refresh`, install
it only on this repository, and grant `contents: write`, `pull_requests: write`,
`issues: write`, `metadata: read`. Configure `vars.REFRESH_APP_ID` and
`secrets.REFRESH_APP_PRIVATE_KEY` as described above. Do not give this App a ruleset
bypass or administration write permission. Use the active ruleset below with
the stated permissions. Legacy branch protection is also recognized when its
GET endpoint is readable; that endpoint requires an additional Administration
read permission. The [active branch rules endpoint](https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch)
needs only Metadata read; [legacy protection](https://docs.github.com/en/rest/branches/branch-protection#get-branch-protection)
needs Administration read.

As a repository administrator, enable auto-merge with this exact command:

```sh
gh api --method PATCH repos/jbaker7989/VetManagementService -F allow_auto_merge=true
```

Save the following JSON as `catalog-main-ruleset.json`. The check names are the
actual pull-request jobs in `ci.yml`: `test`, `eval`, `docker`. GitHub check
contexts use job names, not the workflow display prefix (`CI /`). There is no
browser job in the current workflow. Keep this list and
`REQUIRED_CATALOG_CHECKS` in `lib/rx/refreshCycle.js` aligned with CI job changes.

```json
{
  "name": "main requires PR and CI",
  "target": "branch",
  "enforcement": "active",
  "bypass_actors": [],
  "conditions": { "ref_name": { "include": ["refs/heads/main"], "exclude": [] } },
  "rules": [
    { "type": "pull_request", "parameters": {
      "required_approving_review_count": 0,
      "dismiss_stale_reviews_on_push": false,
      "require_code_owner_review": false,
      "require_last_push_approval": false,
      "required_review_thread_resolution": false
    } },
    { "type": "required_status_checks", "parameters": {
      "strict_required_status_checks_policy": true,
      "required_status_checks": [
        { "context": "test" }, { "context": "eval" }, { "context": "docker" }
      ]
    } }
  ]
}
```

Inspect existing rules first; create once, or update the matching ruleset by ID
instead of creating duplicates:

```sh
gh api repos/jbaker7989/VetManagementService/rulesets
gh api --method POST repos/jbaker7989/VetManagementService/rulesets --input catalog-main-ruleset.json
# To update instead, replace RULESET_ID with the matching numeric ID:
gh api --method PUT repos/jbaker7989/VetManagementService/rulesets/RULESET_ID --input catalog-main-ruleset.json
# Read-only verification:
gh api repos/jbaker7989/VetManagementService --jq .allow_auto_merge
gh api repos/jbaker7989/VetManagementService/rules/branches/main --paginate
```

This also affects human PRs: every change to main must use a PR and pass all
required CI checks, while zero approvals are required. Additional organizational
rules or reviewer requirements can still prevent automatic merging. Existing
rules must not give the refresh App a bypass of these checks. The owner should
verify on a real refresh PR that the App triggers `ci.yml`, that a failing check
prevents merging, and that the resulting App-authored merge triggers `cd.yml`.
These live checks require installed credentials/settings and are not simulated
by changing the repository from a development worker.

**Residual risk:** a gate cannot catch label text changes that remove nothing.
These gates are coarse structural checks; a clinically significant dose,
indication or warning edit can pass them. The full diff remains available for
review, and CI/Rx evaluation remains required.
