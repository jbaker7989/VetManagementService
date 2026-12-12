# Analyze #18 (software lane)

Consistency check across spec.md, plan.md, tasks.md, the cycle3 plan and the draft proposal:

- Every SW requirement maps to at least one new named test (tasks.md table); every issue AC is touched by unit, integration
  and E2E tests, but AC1 "independent target" and AC3 "approved policy" cannot be satisfied by this lane — recorded as open gates.
- Ownership: no planned edit touches store/authority/auditEvents/storedRecords/auditHistory/server.js (#21/#24 lanes).
- Conflicts found and resolved: (a) proposal excludes writer read — follow-up removed `s3:GetObject` from the writer;
  existing keys now go through operator reconcile (the earlier GetObject grant was a contract weakening and is withdrawn); (b) proposal uses separate buckets per class —
  adopted, so chains are per class with global sequence contiguity; (c) MinIO unavailable — Versity gateway pinned by digest.
- Risks: a fixture on the same host proves adapter semantics only; Versity is not AWS S3 (condition keys such as
  `s3:if-none-match` in policies are not relied upon; unconditional writer puts can still create a new version, which
  verification detects as `extra_version`). AWS SDK default checksums verified against the provider in integration.
- No test relies on mocks for provider, SQLite, HTTP webhook or CLI claims; pure logic only is unit-tested in-process.

Post-implementation: converge.md maps all 16 tests; no ownership overlap (only new files plus package.json/package-lock.json). The `npm install` of the pinned SDK re-hoisted existing transitive @aws-sdk/@smithy packages used by @earendil-works/pi-coding-agent (lockfile churn only, no direct dependency changes); full suite 252/252 after the change.

Follow-up analysis (coordinator task_ccf88c98dd1d, base dedb80b = #24 + #18 + #21 integrated): three defects confirmed and fixed with
tests first — (1) runtime writer read capability (contract weakening) removed; (2) unacknowledged batch rebuilt from current source after
crash could change composition/key and duplicate events (reproduced against pre-fix code: evidence/red-issue2-prefix-reproduction.log);
(3) the real #25 startup order produces a null-clinic storage.migrate that halted every real clinic archive. Still no edits to store,
auditEvents, auditHistory or other lanes' files; #21 `validateImportProvenance` and #19 `unbound_legacy` vocabulary are reused read-only.
