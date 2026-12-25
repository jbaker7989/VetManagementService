# Converge: #75 tablet tolerance

## Acceptance review
- AC1 / AC5: Fixed doses select the nearest permitted count using exact decimal rational comparisons. Both ±10% boundaries are accepted, and ±10.01% are refused. Scored formulations alone permit halves. Configuration defaults to 10; positive finite values up to 25 are accepted, invalid settings stop module load/startup, and a subprocess test verifies that changing the setting changes acceptance.
- AC2: Ranges retain inclusive bounds and fewest-tablet selection. `isRange` prevents tolerance when display rounding collapses a narrow range to equal bounds. Explicit labelled dose caps remain manual-only through existing conservative parsing and an additional tablet guard; no new cap grammar is inferred.
- AC3: Refusals contain only one closed reason (outside-tolerance, below-smallest-strength, no-strengths), without numeric suggestion fields. Unknown/ambiguous/combination formulations remain unsupported.
- AC4: The K4 card-only helper renders delivered mg and a signed percentage difference, or the closed refusal reason, using textContent. No form or approval-card work was changed.
- Real catalog probes: carprofen at 30 kg delivers 125 mg (5 × 25 mg, −5.5%); firocoxib at 30 kg returns outside-tolerance; firocoxib at 11.4 kg delivers 57 mg; grapiprant at 20 kg delivers 40 mg.

## Verification
Failing-first evidence: five initial unit/catalog tests failed, the new HTTP consultation test failed, and the new Chrome card test failed before implementation. A subsequent narrow-range regression test failed before adding the range discriminator. All raw evidence is in evidence/ and summarized in tasks.md.

Final suites: npm test 1,022 passed / 1 existing TODO / 0 failed (1,023 total); clinical replay 36/36 with 100% capture and safety; Rx replay 24/24 with every metric passing; full serial browser suite 34/34. Eight new automated tests cover unit, integration and end-to-end levels. The complete browser suite was rerun after host contention caused Chrome shutdown failures, without changing assertions or implementation. No storage change requires archive validation.

## Scope and deviations
Only story-owned files and new spec/test files changed. The environment example received an additive default without being read. README and the dose runbook document the signed-off tolerance policy. No routes, dependencies, storage, agent wiring, prompts or recordings changed; K1/K3 and the other worker's K4 form/approval behavior remain untouched. The coordinator later moved K2 to round 8, with no effect on this story.

No scope deviation or unfinished implementation remains. Retaining manual calculation for explicit caps preserves the existing conservative refusal policy while satisfying the prohibition on exceeding a labelled maximum. The additional isRange field closes a rounding edge case required by the range-label policy. Coordinator review and merge remain external to this worker task.
