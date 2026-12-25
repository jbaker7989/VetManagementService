# Implementation plan

Use speciesIn from ecfrParser.js as the single vocabulary, with a small explicit
synonym table in new lib/rx/species.js. Deduplicate matches; return unrecognized
for zero and ambiguous for multiple canonical species. Handle non-string input
as unrecognized. Do not infer from substrings or breed-only text.

Read and canonicalize the patient before constructing/logging the request or
creating a model session. Include the canonical species in the logged request
and use it for response validation. Keep request/response logging fail-closed.
Compare canonical species in recommendation validation and the proposal route.

Owned files: lib/rx/species.js (new), lib/rxAgent.js,
lib/rx/recommendation.js, server.js proposal species check, new tests and specs.
Coordinator authorization msg_070cfba4c8e7 also permits the consultation error
mapping: only invalid_species receives the new HTTP 422 message; other 422s
retain RX_UNVERIFIABLE. No new routes, env vars, UI or storage changes.

Checklist/analyze: AC1/3 map to validator unit and real-store integration tests;
AC2 maps to real-store refusal and HTTP end-to-end tests; AC4 maps to proposal
integration tests; AC5 maps to the vocabulary matrix and canine HTTP test.
Run new tests red first, then focused regression, npm test, clinical and Rx
replay suites. Browser/archive checks are conditional on UI/storage changes.


Coordinator authorization msg_fe1259e250ee additionally permits lib/eval/rx.js
(and scorer only if needed) to exercise the real pre-model refusal for unsupported
species. Use a synthetic in-memory store that counts every agent-message write
and a model session factory that counts and refuses any attempt. The metric can
pass only with invalid_species, the exact refusal message, zero model calls and
zero messages. Recognized species keep the existing recorded-answer path.
Recordings and thresholds remain unchanged; no re-recording is authorized.

Review follow-up: change implementation only in lib/rx/species.js. Before
speciesIn, remove weak livestock words from longer input values; retain them
when they alone comprise the trimmed value. Preserve other tokens, the existing
synonym table, canonical ambiguity behavior and speciesIn itself. Add unit,
real-store consultation and HTTP regressions in the story test file, then run
the full suite at concurrency 2 and both replays. No browser/archive gate is
triggered by this backend canonicalization change.
