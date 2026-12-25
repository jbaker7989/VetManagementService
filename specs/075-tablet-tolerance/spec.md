# #75 Tablet tolerance

## Requirements
- AC1 Single-value labels select the nearest whole tablet count, or half count for an explicitly scored formulation, within inclusive ±RX_TABLET_TOLERANCE_PCT%. Default 10; positive finite numbers at most 25 only, otherwise startup fails. Both over and under are permitted. Product-owner sign-off is recorded on #75 and in the Round 7 plan.
- AC2 A suggestion never exceeds a labelled maximum. Tablet selection applies parseable total-mg maxima as hard caps; per-weight maximum wording is not a total cap. Unsupported total-mg caps refuse with labeled-maximum. Amount quotes that the dose parser cannot interpret still require manual calculation. Range labels retain their inclusive range and fewest-tablet policy.
- AC3 No fit returns a closed reason: outside-tolerance, below-smallest-strength, no-strengths, or labeled-maximum. Below-smallest-strength applies when the target is below the minimum permitted whole/half strength and no tolerated candidate fits.
- AC4 Cards show delivered mg and signed percentage difference, or the closed refusal reason.
- AC5 Cover all four issue probes, scored halves, below-smallest-strength and exact 10% versus 10.01% boundaries.

## Clarify
K4 gives this story the card helper only. K1–K3 and form/approval changes belong to other workers. No route, storage, prompt or agent changes. Review correction: distinguish total-mg caps from per-weight wording, allow candidates at or below a parseable cap, and expose labeled-maximum when the cap blocks all otherwise permitted candidates. Keep the conservative dose-quote parser unchanged.
