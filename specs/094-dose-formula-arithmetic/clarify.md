# Clarification record: #94

| # | Question | Decision | Why |
| --- | --- | --- | --- |
| C1 | Explicit conversion or more weight precision? | Explicit conversion (AC1a). | The plan prefers it; a vet can check both steps. |
| C2 | How precise is the converted weight in pounds? | The fewest decimals, at least 2 (as in the issue's example), at which the displayed rate × displayed pounds rounds half-up to the displayed result at both ends of the range. Never more than the exact product (kg decimals + 5), which always works. | A fixed 2 decimals is not enough for high per-lb rates: 1 kg at 25 mg/lb is 55.1 mg, but 25 × 2.20 = 55.0. Example: `1 kg × 2.20462 = 2.205 lb; 25 mg/lb × 2.205 lb = 55.1 mg`. |
| C3 | Does "=" in the conversion step mean exact? | No. As with the existing mg result, "=" means "equals at the precision shown". 30 × 2.20462 = 66.1386, shown as 66.14. The property test checks that the exact conversion rounds half-up to the shown pounds. | Matches the issue's example verbatim; mixing "≈" and "=" was judged more confusing. |
| C4 | How is the weight in kg shown? | Exactly as recorded, as a plain decimal (30 kg, 12.34 kg, 0.0000001 kg), never rounded and never in exponent notation. Previously the per-kg path showed `30.0 kg`. | Rounding kg breaks the per-kg property (AC1b): 2 mg/kg × 12.3 = 24.6, but the dose is 24.7. |
| C5 | Rates? | Printed as plain decimals of the parsed label rate (no exponent notation). | Same reason as C4. |
| C6 | Result? | `minMg`/`maxMg` are unchanged (AC2b). The printed mg result is formatted from the exact rounded integer rather than `Number#toFixed`, so it cannot drift at very large values. | Equal to `minMg.toFixed(1)` for every realistic dose. |
| C7 | "Minimum and maximum accepted weights"? | `calculateDose` accepts any positive finite weight and refuses a result above `Number.MAX_SAFE_INTEGER` tenths of a mg (`numeric-result-out-of-range`). The property test covers 1e-7 kg, 0.001 kg and, per fixture, the largest whole kg that still calculates, and checks that ten times it is refused. | No weight bound is added; that is a policy change outside #94. |
| C8 | Multi-phase labels (loading/maintenance, alternatives)? | Each phase carries its own full formula, including the conversion, followed by its verbatim frequency text. | Each phase line must be checkable on its own. |
