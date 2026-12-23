# Tasks

- [x] Read constitution, plan, issue and related implementation.
- [x] Clarify enumeration API with coordinator; record reviewed name provenance.
- [x] AC1/2: red unit regression: gabapentin caution, dose questions/reason/cautions,
  accepted-name/ingredient permission, rejected-name denial, exact label/notice exemption.
- [x] AC2: red enumeration and whole-word matching unit coverage.
- [x] AC3/4: red length/count boundary and duplicate canonical citation unit tests.
- [x] AC1: red SQLite agent integration: retry once, durable validation audit.
- [x] AC1: red HTTP end-to-end: repeated unsafe reply returns 422 without unsafe text.
- [x] Implement validator, K4 list/index, catalog names API and brain paragraph.
- [x] Focused green, full tests, general eval replay and Rx eval replay.
- [x] Converge against ACs and commit once with required co-author trailer.

Failing-first evidence: `node --test test/rx-free-text.test.js` before production
changes: 17 tests, 0 pass, 17 fail (932.11 ms). The first test reproduced the
gabapentin caution reaching recommendation output; dose/length/count tests also
accepted unsafe output. Duplicate test retained two options, names() and K4 module
were absent, agent used one prompt instead of two, HTTP returned 200 instead of
422. Log: /tmp/r4-83-red.log. After implementation the same 17 tests pass
(1524.38 ms), including real SQLite audit-chain and HTTP entry point assertions.

Supplementary review tests cover distinct active ingredients, cross-option names,
rejected-sibling permissions, own-notice boundaries and regex metacharacters:
19/19 pass (1699.89 ms). Focused run with existing species-subsection and refresh
workflow tests: 49/49 pass (3194.97 ms). Initial full suite: 655/657 pass; fixed
the fixture's missing JSON input and restored the original full-section substring
requirement (alongside species substring) before adding the notice alternative.
Neither failure was a timeout. No origin/main timing comparison was needed.

Final required gates: `npm test` 659/659 (53192.22 ms),
`npm run test:eval -- --replay` 36/36 (capture/safety 100%),
`npm run test:eval -- --suite rx --replay` 23/23 (all metrics 100%).
No browser run: no UI work. `git diff --check` clean. No pending owner action.

## Review corrections

- [x] Red unit: bad-quote sibling's own-drug/dose caution cannot fail valid output;
  oversized cautions still fail even on rejected siblings.
- [x] Red unit: glucose/syrup detection exclusions; insulin, gabapentin and metals
  still detected, and excluded names remain in catalog lookup.
- [x] Red real SQLite integration: rejected sibling causes no retry and is audited.
- [x] Red HTTP end-to-end: monitoring caution passes; insulin/gabapentin fail.
- [x] Implement accepted-only caution collection and reviewed exclusion JSON.
- [x] Rerun full tests and both replays; amend the story's single local commit.

Review failing-first: before production corrections, `node --test
test/rx-free-text.test.js` passed 17/24 and failed 7 (1903.74 ms), including
all five new unit/integration/HTTP tests and two updated expectations for hidden
invalid-label cautions. The bad-quote sibling raised a whole-response name/dose
error, glucose/syrup were present in the index, the agent retried and returned
unverifiable for a valid sibling, and benign HTTP monitoring returned 422.
Log: /tmp/r4-83-review-red.log. Both failures reproduce the review findings.

Review final verification: focused free-text/refresh tests 27/27 (753.78 ms);
`npm test` 664/664 (40368.28 ms), no failures/skips/cancellations;
general eval replay 36/36 (capture/safety 100%); Rx eval replay 23/23
(all metrics 100%). `git diff --check` clean. No timeouts or recording changes.
