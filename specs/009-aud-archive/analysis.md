# Analyze #18 (software lane)

Consistency check across spec.md, plan.md, tasks.md, the cycle3 plan and the draft proposal:

- Every SW requirement maps to at least one new named test (tasks.md table); every issue AC is touched by unit, integration
  and E2E tests, but AC1 "independent target" and AC3 "approved policy" cannot be satisfied by this lane — recorded as open gates.
- Ownership: no planned edit touches store/authority/auditEvents/storedRecords/auditHistory/server.js (#21/#24 lanes).
- Conflicts found and resolved: (a) proposal excludes writer read; plan grants `s3:GetObject` for idempotent compare —
  surfaced as an approval question, not silently adopted for production; (b) proposal uses separate buckets per class —
  adopted, so chains are per class with global sequence contiguity; (c) MinIO unavailable — Versity gateway pinned by digest.
- Risks: a fixture on the same host proves adapter semantics only; Versity is not AWS S3 (condition keys such as
  `s3:if-none-match` in policies are not relied upon; unconditional writer puts can still create a new version, which
  verification detects as `extra_version`). AWS SDK default checksums verified against the provider in integration.
- No test relies on mocks for provider, SQLite, HTTP webhook or CLI claims; pure logic only is unit-tested in-process.

Post-implementation: converge.md maps all 16 tests; no ownership overlap (only new files plus package.json/package-lock.json). The `npm install` of the pinned SDK re-hoisted existing transitive @aws-sdk/@smithy packages used by @earendil-works/pi-coding-agent (lockfile churn only, no direct dependency changes); full suite 252/252 after the change.
