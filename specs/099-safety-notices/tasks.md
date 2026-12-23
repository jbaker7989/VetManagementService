# Tasks and acceptance mapping

- [x] Unit AC1: parse real single/multiple application documents; isolate mixed rules.
- [x] Unit AC2: attach synthetic safety/recall notices, exact excerpts, idempotency.
- [x] Integration AC1/AC3: withdrawn drug hidden in search and rejected by validation;
  CFR-only and partial matches retained in unmatched/source disagreements.
- [x] Integration AC4: paging, empty result, failed page, malformed and offline source.
- [x] End-to-end AC2/AC3/AC4: fixture build twice, hashes, versions, retained notices,
  CLI import; unreachable source leaves published bytes unchanged.
- [x] Implement importer, application, catalog/build integration and documentation.
- [x] Run npm test and both replay suites; record counts in converge.md.

Failing-first: `node --test test/safety-notices.test.js` initially failed 0/1
with ERR_MODULE_NOT_FOUND for lib/rx/safetyNotices.js before implementation.
Follow-up red tests reproduced omitted-final-page rejection (7/8), absent
standalone notice diff (8/9), and acceptance of truncated XML (10/11), each
before its fix. All 11 story tests subsequently passed. Full evidence and
limitations are recorded in converge.md.

## Review fixes: K2 removed identities and K3 shared sections

- [x] Integration AC3/K2: build diff retains `removed` CFRs and adds
  `removedDrugs: [{ cfr, name }]` from the previous catalog; subsequent build
  with no removals publishes an empty array.
- [x] Unit AC1/AC2/K3: accumulate and carry forward `withdrawnApplications`
  across fresh catalog inputs; duplicate records and repeated runs add nothing.
  A shared section stays approved until every application is withdrawn.
- [x] Integration AC1/K3: withdrawing A from [A, B] leaves search available;
  later withdrawing B hides the section and validation rejects it with
  `drug is withdrawn`. Existing single-application withdrawal test stays green.
- [x] End-to-end AC1/AC2/AC3: local Green Book and notice fixture builds publish
  `notices.partialWithdrawals: [{ cfr, noticeId, applicationNumbers, remaining }]`,
  preserve cumulative application state, add no partial source disagreement,
  produce no additions on repeat, and fully withdraw after the final notice.
- [x] Implement both fixes without changing the existing `removed` field.
- [x] Required final checks: npm test 655/655; general replay 36/36;
  Rx replay 23/23; git diff --check clean.

Review failing-first: before implementation, `node --test
test/safety-notices.test.js` passed 11/15 and failed all four new tests:
missing `removedDrugs` (undefined), shared section wrongly `withdrawn`, search
returning zero instead of one, and fixture build wrongly `withdrawn`.
After implementation the same command passed 15/15. Required full-suite
results are recorded in converge.md.
