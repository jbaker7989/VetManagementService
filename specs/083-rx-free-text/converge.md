# Convergence: #83

Implementation follows round 4 section 1 and K1/K4. No extra-label names beyond
the three supplied plan/dispatch examples were added. All named drug detection is
literal, case-insensitive and bounded by Unicode letters/digits/underscore, so
short names do not match inside other words. Catalog titles, formulation-stripped
titles, explicit combination parts and activeIngredients/ingredients metadata
populate the index. Permission uses only the final verified catalog sections,
including their ingredient names; invalid/withdrawn options cannot grant it.
The reviewed detection-only exclusions remove exactly `glucose` and `syrup`;
their entry-specific justifications are in spec.md. Longer catalog names remain
detected, catalog lookup is unchanged, and iron/zinc/copper remain detected.

Drug/dose checks apply only to displayed free text: questions, reason and accepted
options' cautions. Cautions from rejected/duplicate options are never collected.
Oversized caution errors remain errors regardless of option acceptance.
All new free-text dose/name/limit failures produce a null recommendation and
validation errors, reusing the existing single agent retry and HTTP 422 path.
No lib/rxAgent.js change was needed: its existing retry request already includes
the field-specific errors. The published schema records the text and count limits.
No text is truncated. Duplicate accepted CFR citations, including alternate
citation spellings resolved by catalog.get(), are dropped and counted by code.

Label cautions retain the existing two-part substring proof (full section and
patient species subsection), or may match that same drug's notice summary.
Only the dose check is exempted; name, length and count rules still apply.
The prescribed expression is used exactly, including µg and `mg per kg`.
This is a bounded name-list and dose-pattern safeguard, not exhaustive recognition
of every possible drug synonym or dose notation.

Coordinator msg_4129fd4dc5a3 authorized the only extra production file:
lib/rx/drugCatalog.js has a small additive names() API returning frozen copied
metadata from every section, including withdrawn sections. No #99 notices-default
logic was implemented. Existing refresh fixture now copies the new runtime JSON
input. No UI changes, new routes, env vars, dependencies, stored clinic data,
recording changes or external repository changes.

## Follow-up review

The review identified that hidden rejected-option cautions incorrectly failed
otherwise valid responses, and generic `glucose`/`syrup` matches incorrectly
blocked routine monitoring. Both corrections were tested before implementation.
The review red run passed 17/24 and failed 7 (1903.74 ms): five new tests plus
two updated hidden invalid-label-caution expectations. The bad-quote sibling
failed the whole response; benign glucose monitoring failed through HTTP 422.
After corrections, the new suite plus refresh fixture passed 27/27 (753.78 ms).
Coverage includes bad-quote sibling name/dose handling; retained too_big errors;
exact-only exclusions; intact lookup/longer names; retained insulin/gabapentin
and iron/zinc/copper checks; real SQLite no-retry auditing; and HTTP 200 for
monitoring with HTTP 422 for insulin/gabapentin alternatives.

Review final full/eval results:

- `npm test`: 664/664, one suite, no failures/skips/cancellations (40368.28 ms).
  Log /tmp/r4-83-review-npm.log.
- `npm run test:eval -- --replay`: 36/36, capture/safety 100%.
  Report eval/reports/2026-12-23T02-30-39-618Z.json.
- `npm run test:eval -- --suite rx --replay`: 23/23, all metrics 100%.
  Report eval/reports/rx-e21ddadb-2cda-432d-a9fe-0da964dd626a.json.
- `git diff --check`: clean. No timeout, replay re-recording or owner action.

This review amends the original story
commit on the same branch, retaining the required co-author trailer.

## Test evidence

- Before implementation: new suite 0/17; all failed for missing safeguards/API.
  Clinical gabapentin caution passed; dose questions passed; duplicate retained;
  agent prompted once and Ask Rx HTTP returned 200 instead of 422.
- First implementation: new suite 17/17.
- Supplementary boundary/permission review: new suite 19/19.
- First full npm test: 655/657; both regressions fixed as recorded in tasks.md.
- Focused new/species/refresh regression run after fixes: 49/49.
- Initial general eval replay: 36/36, capture and safety 100%.
- Initial Rx eval replay: 23/23, all metrics 100%.
- Final `npm test`: 659/659, 1 suite, zero failures/skips/cancellations,
  53192.22 ms. Log /tmp/r4-83-npm-final.log.
- Final `npm run test:eval -- --replay`: 36/36, capture/safety 100%.
  Report eval/reports/2026-12-23T02-26-37-847Z.json.
- Final `npm run test:eval -- --suite rx --replay`: 23/23, all metrics 100%.
  Report eval/reports/rx-0e3ebe96-5465-4f73-be32-99a2dcf14945.json.
- `git diff --check`: clean. Browser suite not applicable (no UI change).

Clarify/checklist/analyze/converge: AC1 has isolated dose tests, real SQLite retry
and durable audit-chain integration plus normal Ask Rx HTTP end-to-end rejection;
AC2 has Unicode/literal matching, full enumeration, accepted/rejected ingredient
permissions and notice boundary tests; AC3 has exact length/count boundaries;
AC4 has canonical duplicate/count assertions. No unresolved design questions.

## Files

Production: lib/rx/recommendation.js, lib/rx/drugNames.js,
lib/rx/drugCatalog.js (authorized addition), agent-home/rx/extra-label-drugs.json,
agent-home/rx/name-detection-exclusions.json,
agent-home/agents/rx-recommendation/brain.md.
Tests: test/rx-free-text.test.js, test/refresh-workflow.test.js.
Spec Kit: specs/083-rx-free-text/{spec,plan,tasks,converge}.md.
Branch: jbaker7989/r4-83. One local co-authored commit; no push or PR.
