# #47 MA-05 deterministic dose calculation

Source: issue #47 and docs/product/02-planning-and-alignment/plan-issues-44-46-47.md.
The constitution was read before planning. No model, network, UI or prescription writes.

Acceptance criteria:
1. Parse mg/kg and mg/lb single values, ranges, equivalent pairs, alternative schedules,
   loading/maintenance and verbatim frequency text; refuse ambiguous or unsupported amounts.
2. Server-owned weightRecordedAt on creation/change only; ignore supplied values in store/intake;
   legacy weights remain undated. Reject missing, stale, invalid or future weights/dates.
3. Exact decimal arithmetic using 2.20462 lb/kg and half-up 0.1 mg, with formulas per phase.
4. Suggestions use only Specifications tablet/caplet/chewable strengths, whole tablets or explicitly
   scored halves, within the supplied labeled range, fewest tablets, with delivered mg and difference.
5. At least 30 real dog/cat catalog fixtures, unusual and unsupported patterns, seeded properties.
6. Configurable default 30-day freshness and operational documentation.
7. Prescription calculation persistence is explicitly deferred to #45 by the supplied task/plan.
