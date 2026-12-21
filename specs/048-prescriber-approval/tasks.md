# Tasks

- [x] Read constitution, shared plan, issue and clarify startup scope.
- [x] Unit: link validation, normalized name/fallback and multiple/missing prescriber resolution (AC1/2/4/6).
- [x] Integration: real gate/datastore rejects wrong actor without mutation and preserves rejection actor; ordinary/local proposals remain approvable (AC2/3/5).
- [x] End-to-end: real OIDC HTTP pending queue, matching vet approval, other vet/front desk 403 and durable denied evidence, missing-link explanation (AC2–4).
- [x] Browser: actual approval card text, disabled Approve, enabled Reject, safe prescriber text (AC4).
- [x] Run tests failing first, implement, run focused tests and all required suites.
- [x] Record convergence and make one local co-authored commit, no push/PR/issue changes.

Review follow-up:

- [x] Unit: mixed-prescriber proposal has a closed multiple_prescribers reason.
- [x] Integration: unrelated edit with no medication parameter permits staff approval.
- [x] End-to-end: Dr. B alone signs new B medication while existing Dr. A medication stays unchanged.
- [x] End-to-end and browser: mixed-prescriber proposal cannot be approved and instructs separate proposals.
- [x] Record append-contract clarification, run all four required suites, and commit on the same branch.
