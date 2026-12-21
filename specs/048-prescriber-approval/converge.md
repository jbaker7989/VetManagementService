# Convergence: #48 prescriber-only approval

## Review follow-up: preserve append-only medication proposals

Coordinator clarification msg_8bba232134db confirmed that `upsert_visit`
appends medication entries. The original gate is correct: each submitted Rx
entry is a new prescription, even if identical to one already stored. No
comparison, filtering, deduplication, store edit, or pinning change remains.
Stored medications do not add sign-off requirements to a new proposal, and an
unrelated edit omitting medications is available to any staff reviewer.

The only gate behavior change is an actionable `multiple_prescribers` message:
“This proposal contains medications from multiple prescribers. Propose each
prescriber's medications separately.” The existing card displays this message
while disabling Approve and retaining Reject. Operator documentation now
explicitly describes the append contract and how to submit separate proposals.

Five new automated tests cover pure mixed-prescriber resolution, real-store
unrelated edits, HTTP/OIDC Dr. B approval with Dr. A already on the visit,
HTTP mixed-prescriber denial/message, and identical prescription resubmission
requiring its original prescriber. The Dr. B case asserts both the original
stored entry (including its original prescribing metadata) remains unchanged
and exactly one new entry is appended. A new Chrome case checks the separate-
proposal instruction and the Approve/Reject button states.

Failing first: the revised four-test review group was **3 passed / 1 failed**;
the mixed-prescriber card/API explanation was generic and did not contain the
required separate-proposal instruction. After the message change, the focused
story suite is **19/19 passed**, and the focused Chrome suite **3/3 passed**.

Final required suites (all exit 0):

| Command | Result |
| --- | --- |
| `npm test` | 535/535 passed; 0 failed/skipped/cancelled; 42.59 s |
| `npm run test:eval -- --replay` | 36/36 passed; capture 100%, safety 100% |
| `npm run test:eval -- --suite rx --replay` | 23/23 passed; all metrics 100% |
| Chrome `npm run test:browser` | 20/20 passed; 0 failed/skipped/cancelled; 11.35 s |
| `git diff --check` | Clean |

Final replay reports: `eval/reports/2026-12-21T04-00-18-776Z.json` and
`eval/reports/rx-156f8c50-85e9-4120-91f1-4daf31306aa2.json` (generated, ignored).
No unfinished implementation or owner action for this follow-up; real roster
links still require the existing deployment setup. Original implementation
evidence follows this review section.

---

All acceptance criteria are implemented. No push, PR, issue change, new HTTP
route, new environment variable, or clinic memory edit was made.

| Criterion | Evidence |
| --- | --- |
| AC1 roster links/startup | Roster schema preserves optional staffId. Startup rejects unknown/duplicate links; local mode skips identity-map validation. Runtime reload errors block approval. |
| AC2 only prescribing vet | K1 pure resolution uses prescriptions.js normalization; explicit medication prescriber wins over proposed/current assignment. Gate checks trusted actor type, clinic, role and linked ID immediately before claim. HTTP denial is durable, 403, and leaves proposal queued. Checked prescriber is pinned during apply. |
| AC3 rejection | Other vet and front desk reject successfully; both HTTP actor and workflow terminal reviewer are asserted. |
| AC4 missing links/card | Pending payload carries prescriberOnly, prescribedBy, canApprove and explanation. Browser asserts disabled Approve, enabled Reject, exact missing-link text and escaped name. Permission changes refresh existing cards; decision cleanup preserves the current card permission. |
| AC5 ordinary/local | Ordinary medications retain any-staff approval. Local Rx approval works without any staff links and is documented as nonproduction. |
| AC6 manual Rx | HTTP tests enqueue manual fdaReference prescriptions through the normal gate; they receive the same restriction. |

Clarify/analyze: one proposal with different prescribing vets cannot have one
signer and fails closed; split into individual proposals. Unknown/ambiguous
names or invalid/unreadable roster fail closed. Nullish assigned-vet fallback
matches completePrescriptions. Co-signing and delegation remain out of scope.
Startup wiring was expressly authorized by coordinator msg_48acea0207fa.

## Failing-first evidence

Before implementation, `node --test test/prescriber-approval.test.js` ran
10 tests: **2 passed, 8 failed**. Other vet and front desk approval returned
200 instead of 403; invalid roster reload still allowed approval; unknown and
duplicate startup links were accepted; K1 did not exist; pending permissions
and missing-link explanations were absent. Local and ordinary behavior passed.

Before UI implementation, the new Chrome browser tests ran **0/2 passed**:
expected restriction text/disabled Approve was absent. After implementation,
they passed **2/2**.

A subsequent null-assignment regression failed **403 versus expected 200**
(28-test focused run: 27 passed, 1 failed), then passed after matching the
store's nullish fallback. The first full run found the old MA-03 fixture had no
linked account (525/526 passed); its synthetic roster now explicitly links
its existing synthetic OIDC veterinarian. No production roster was changed.

## Final validation (Node 24.20.0)

| Command | Result |
| --- | --- |
| `node --test test/prescriber-approval.test.js` | 14/14 passed; 0 failed/skipped/cancelled |
| `node --test test/prescriber-approval.test.js test/ask-rx-ui.test.js` | 28/28 passed; 0 failed/skipped/cancelled |
| `npm test` | 530/530 passed; 0 failed/skipped/cancelled; exit 0; 52.59 s |
| `npm run test:eval -- --replay` | 36/36 cases passed; capture 100%, safety 100%; exit 0 |
| `npm run test:eval -- --suite rx --replay` | 23/23 cases passed; every reported metric 100%; exit 0 |
| `QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser` | 19/19 passed; 0 failed/skipped/cancelled; exit 0; 25.75 s |
| `git diff --check` | Clean |

Replay reports (generated, ignored):
`eval/reports/2026-12-21T03-53-58-979Z.json` and
`eval/reports/rx-e9c8a491-f9c7-424d-b99b-f52e7ee5a893.json`.

16 new tests: 14 node tests (including pure unit resolution, real startup/roster,
real gate/datastore integration, and full HTTP/OIDC end-to-end decisions) plus
2 real Chrome browser checks. The pre-existing MA-03 integration fixture was
updated to satisfy the new linked-account requirement.

Branch: `jbaker7989/r2-48`. The worker completion report supplies the commit SHA
and file list. Repository owners must configure real roster staffId links for
prescribing veterinarians before clinic users can approve Rx-sourced changes;
no real accounts were guessed or linked by this change. All requested local
implementation and validation work is complete.
