# Production dependency audit

CI's `audit` job runs Node 24, `npm ci`, then `node scripts/audit-gate.js`.
The gate executes `npm audit --omit=dev --json --audit-level=high
--registry=https://registry.npmjs.org` against installed lockfile dependencies.
Only the public npm registry receives the npm audit dependency inventory; do not
include application records, repository files or personal data in audit requests.
The command does not read `.env`. Malformed reports and npm execution/registry
errors fail closed. Moderate, low and informational advisories do not block CI.

The gate compares concrete high/critical advisory GHSA IDs and affected package
names. Inherited parent vulnerability entries refer to the same underlying
advisories and do not require duplicate exceptions. New advisories for an already
allowlisted package still fail. The Actions summary lists matching exceptions,
including owner, reason, fixing issue and expiration. All allowlist entries are
validated, even after an upgrade removes the advisory: remove obsolete entries.

## Owner setup alongside #101

Follow [catalog refresh owner setup](catalog-refresh.md#auto-merge-and-repository-setup)
and [production branch protection](production-runbook.md). Require the actual PR
check contexts `test`, `eval`, `docker`, and **`audit`** on main after the new job has
run once. This is an owner action; this story does not change repository settings.
A failed audit also holds auto-merge of catalog refresh PRs. #101's runtime
verification continues to verify the original minimum checks; the repository
rules enforce the additional audit check.

Dependabot configuration requests weekly npm and GitHub Actions updates and
groups security updates separately for each ecosystem. The owner should verify
that Dependabot security updates are enabled for the repository if necessary.

## Triage a failure

1. Inspect the audit job's step summary. Reproduce with `npm ci` then
   `node scripts/audit-gate.js`. An npm/network/schema error requires repair and a
   rerun, never an exception. The gate intentionally omits raw npm errors from
   its summary so logs or issue bodies cannot accidentally copy local data.
2. For each new high/critical GHSA, examine the public advisory, affected package,
   dependency path and available fix with `npm audit --omit=dev --json
   --registry=https://registry.npmjs.org`. Prefer upgrading and testing the fix.
3. If a fix must wait, review and add a narrowly scoped exception in
   `security/audit-allowlist.json`, linked to its fixing issue. The owner must
   accept the risk; do not extend an exception silently to keep CI green.
4. Run the gate, `npm test` and both eval replays, and review the PR and summary.
   Remove exceptions once dependencies are fixed. Expiration failures require a
   fix or a newly reviewed exception with an accurate new added date.

Example exception (use the actual advisory ID and fixing issue):

```json
{
  "id": "GHSA-mrhx-c7xc-m3w5",
  "package": "zod",
  "reason": "Existing advisory; pending reviewed zod major upgrade (#69).",
  "owner": "repository owner",
  "added": "2026-12-22",
  "expires": "2027-02-20",
  "issue": "https://github.com/jbaker7989/VetManagementService/issues/69"
}
```

Dates are strict UTC calendar dates. An exception expires at 00:00 UTC on
`expires`; `expires` must be after `added` and at most 60 days later. Future
`added` dates, malformed/missing fields and duplicate id/package pairs fail.
Use a shorter period where possible. The initial seed was measured against the
public registry on 2026-12-22: 17 affected production packages (7 high, 3 critical,
7 moderate), containing 21 distinct high/critical concrete advisories.
Non-breaking fixes link #67, pi-coding-agent major fixes #68 and zod #69.

## Weekly alert

`security-audit.yml` runs Mondays at 12:00 UTC and supports manual dispatch. It
always checks out main. A failed gate opens or updates the exact-title issue
**Dependency audit: new high or critical advisory**, with the sanitized summary
and run link. It searches paginated issues in all states, excludes pull requests,
and reopens the existing issue rather than creating a duplicate. Workflow
concurrency serializes these writes. It uses only `GITHUB_TOKEN` with job-level
`issues: write` and `contents: read`. A registry or exception-validation failure
also reports under that same title. A failed installation before the gate runs
remains visible in Actions and does not masquerade as a new advisory.

Successful audits leave any existing issue for the owner to close after review.
Live issue creation and branch-rule enforcement need owner verification in
GitHub; automated tests exercise the issue client without changing GitHub data.
