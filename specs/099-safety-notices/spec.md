# #99 CVM withdrawal and safety notices

AC1: Import Federal Register withdrawal actions and match only application numbers.
Matched withdrawn drugs disappear from search and recommendation validation rejects them.
CFR references alone never withdraw shared sections. Partial matches remain reviewable.

AC2: Preserve exact notice excerpts, attach safety communications and recalls using K1,
and deduplicate by document ID across successive builds. Preserve earlier withdrawals.

AC3: K2 diff includes newlyWithdrawn, added and unmatched notices; new unmatched
withdrawals create sourceDisagreements to hold auto-merge. Include diff version fields.

AC4: Page through the complete source window (previous asOf inclusive; initially three
years), hash raw inputs and fail before publication on network/schema/parse failure.
Tests use only local real government fixtures or explicitly synthetic normalized records.

Clarify: No fuzzy/name/CFR withdrawal matching. HTML-only sources are not scraped.
Proposals and partial withdrawals require review rather than withdrawing entire applications.
