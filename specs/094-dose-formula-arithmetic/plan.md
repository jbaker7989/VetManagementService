# Plan: #94 Displayed dose formula reproduces its own result

**Spec:** `spec.md` · **Clarifications:** `clarify.md` · **Owner files:** `lib/rx/dose.js` (changed); `public/rx.js` (read, unchanged: it prints `phase.formula` verbatim)

## Decision (AC1a): explicit conversion
The plan prefers the explicit conversion, and this story uses it. A per-lb phase now reads:

```
30 kg × 2.20462 = 66.14 lb; 2 mg/lb × 66.14 lb = 132.3 mg once daily
```

A per-kg phase needs no conversion and shows the recorded weight unrounded (AC1b):

```
2 mg/kg × 12.34 kg = 24.7 mg once daily
```

Ranges keep one weight and show both ends (AC1c): `30 kg × 2.20462 = 66.14 lb; 5–15 mg/lb × 66.14 lb = 330.7–992.1 mg`.

## Display rules (see clarify.md C2–C6)
1. **kg** is printed exactly as recorded, as a plain decimal (`plain(kg)`), never rounded and never in exponent notation.
2. **Pounds** use the fewest decimals `p`, starting at 2 (or fewer if the exact product has fewer), at which the shown rate × shown pounds rounds half-up to the same 0.1 mg as the exact calculation, at both ends of the range. If no shorter form works, the exact product is shown (kg decimals + 5 places), which always works. Example: `1 kg × 2.20462 = 2.205 lb; 25 mg/lb × 2.205 lb = 55.1 mg`, because 25 × 2.20 = 55.0.
3. **Rates** are printed as plain decimals of the parsed label rate.
4. **The mg result** is the exact rational rounded half-up to 0.1, formatted from BigInt (`fixed(…, 1)`), which equals `minMg.toFixed(1)` for every realistic dose and cannot drift at very large values.
5. "=" means equal at the precision shown, as it already did for the mg result (C3).

## Unchanged (AC2b)
`minMg` and `maxMg` are still `round(rate × exact weight)`, computed before and independently of the display. The display search only reads them. `isRange`, `label`, `frequencyText`, refusals and tablet suggestions are unchanged.

## Interfaces
- `calculateDose(...)` returns the same shape; only the `formula` string of each phase changes.
- New private helpers in `lib/rx/dose.js`: `fixed(a, places)` (half-up to a plain decimal string), `places(a)`, `plain(a)`, `equals(a, b)`, `LB_PER_KG_TEXT`.
- No change to `public/rx.js`, `lib/rx/uiContracts.js` or the API. The card already prints the formula verbatim.

## Rx behaviour digest
`lib/rx/dose.js` is one of the files hashed by `rxBehaviorDigest()` (`lib/rx/behavior.js`, MA-25, #156), so the digest changes:
- before (r14/plan 4cf9e13): `67b8f6cb1e906b4e195e2a21e2cb865c8b4c43dd1278406c4759182ba6b792b6`
- after: `d93166c4a5f6819a538b8fa0e5408aa565d00ecf78cea789b0587e9bef81cadf`

Ask Rx enablement compares this digest with the recorded live Rx report, so the owner must record a new live Rx report before re-enabling Ask Rx in any clinic. The Rx suite digest (`suiteSha256 628e8848…aa4f`) is unchanged.

## Test design
See `tasks.md`. The property test re-reads each formula with its own BigInt arithmetic (no shared code with `dose.js`) and checks four things:
- the kg shown equals the recorded weight;
- kg × 2.20462 rounds to the pounds shown;
- each displayed rate end × displayed weight rounds half-up to the displayed result end;
- `minMg`/`maxMg` equal an independent exact reference.
