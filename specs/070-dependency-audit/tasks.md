# Tasks and evidence

- [x] AC1/2 unit: new high/critical fails, matching exception passes with complete summary, moderate ignored, expired/future-added/overlong/malformed exceptions and malformed npm output fail closed, inherited advisories resolve to concrete IDs; exact 60-day exception passes.
- [x] AC1/2 end-to-end: real CLI with a fake npm executable checks exact production/public-registry args, new-advisory exit 1, valid-exception exit 0, unreadable allowlist exit 1 and summary file contents.
- [x] AC1/2 integration: injected npm boundary checks execution errors, non-audit exit status and invalid JSON without exposing raw output.
- [x] AC3 integration: issue reporter with fake GitHub boundary checks all-state paginated lookup, exact-title matching, create once/update existing closed issue, reopen and summary/run-link body.
- [x] AC1/3/4 workflow assertions: audit job, weekly/manual main audit, serialized failure reporting with scoped permissions, Dependabot groups and required-check runbook agreement.
- [x] Implement and seed only real current concrete advisories, map fixes to #67/#68/#69, add runbooks and fix SC2337 pipes.
- [x] actionlint all workflows and live public-registry gate pass.
- [x] Both clinical (36/36) and Rx (23/23) eval replays pass.
- [x] Final full suite 653/653, converge and local co-authored commit.

## Failing first

Before adding implementation or workflows, ran:
`node --test test/audit-gate.test.js test/audit-issue.test.js test/workflows.test.js`.
Result: 13 reported tests, 8 passed, 5 failed. Both new test modules failed to
import their missing implementation; all three new workflow cases failed on the
missing audit job, weekly workflow and Dependabot configuration. Log:
`/tmp/vet-70-red.log` (local ephemeral evidence, not required for reproduction).

After implementation: same selection 20/20. Added positive CLI/unreadable-file
coverage and ran with env inventory: 23/23. First full suite: 651/652 passed;
only failure was missing GITHUB_STEP_SUMMARY documentation. Added the permitted
commented .env.example entry; no timing failures occurred.

## Decisions and authorization

Canonical IDs are concrete npm via GHSA identifiers plus package, with inherited
parents resolved rather than broadly exempted. Expiry is exclusive at UTC
midnight; all entries are validated including stale entries. Summary escapes
Markdown/HTML control characters and never includes raw command stderr/output.
The reporter searches all issue pages/states, excludes PRs, and reopens the one
exact-title issue; workflow concurrency serializes writes. Initial expiry is
2027-02-20, 60 days from 2026-12-22. The 17 affected packages include 21 distinct
high/critical advisories; moderate advisories have no exceptions.

Coordinator message msg_8a435c696eaf authorized the production/catalog runbook
edits and directed leaving #101 runtime checks/tests unchanged: those checks are
a minimum, and repository-required audit still blocks auto-merge. No repository
settings, secrets, labels or issues were changed; all issue writes were faked.

Final full `npm test`: 653/653, 1 suite, no failures/skips/cancellations, 61.87 seconds.
Clinical replay: 36/36, capture and safety 100%; Rx replay: 23/23, all metrics 100%.
Actionlint across every workflow and git diff --check pass. Live audit gate passes.
