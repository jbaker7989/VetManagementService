# #75 Tablet tolerance

## Requirements
- AC1 Single-value labels select the nearest whole tablet count, or half count for an explicitly scored formulation, within inclusive ±RX_TABLET_TOLERANCE_PCT%. Default 10; positive finite numbers at most 25 only, otherwise startup fails. Both over and under are permitted. Product-owner sign-off is recorded on #75 and in the Round 7 plan.
- AC2 A suggestion never exceeds a labelled maximum. Existing conservative parsing of explicit dose caps continues to require manual calculation. Range labels retain their inclusive range and fewest-tablet policy.
- AC3 No fit returns a closed reason: outside-tolerance, below-smallest-strength, or no-strengths. Below-smallest-strength applies when the target is below the minimum permitted whole/half strength and no tolerated candidate fits.
- AC4 Cards show delivered mg and signed percentage difference, or the closed refusal reason.
- AC5 Cover all four issue probes, scored halves, below-smallest-strength and exact 10% versus 10.01% boundaries.

## Clarify
K4 gives this story the card helper only. K1–K3 and form/approval changes belong to other workers. No route, storage, prompt or agent changes. Explicit dose caps remain unsupported rather than guessing their regimen scope.
