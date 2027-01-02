# Clarify: #163

| Question | Decision | Why |
| --- | --- | --- |
| What is "the pinned model"? | The first configured model (`configuredModel(env)`), the same pin Rx enablement uses. | AC1 cites MA-07/MA-25; Rx `decide()` uses the first configured model. |
| Must a clinic admin still act after recording? | Yes. Recording enables nothing. The switch stays the clinic's decision, and the evidence is a precondition. | Matches Rx (#156) and keeps one human decision. |
| What happens to an agent already switched on before this change, or whose evidence drifts? | It stays `on` in storage but admission treats it as off with reason `not_evaluated` until a matching report exists. | "Already-enabled states ... fail closed" (plan step 3). No silent data rewrite. |
| Does the triage red-flag override still run when triage is not eligible? | No: an ineligible agent runs nothing, as when it is off. | One simple rule: not eligible equals off. The override stays ahead of model calls when eligible. |
| What is "stale"? | Evidence whose suite, thresholds, case ids or behaviour digest no longer match, or whose date is after now. | There is no rotation period in the issue; drift is measurable. |
| Under-triage denominator and limit? | Cases that expect a model decision; failed drafts count as under-triaged; limit 10%. | A missing suggestion is not a safe suggestion. Ten cases makes 10% one case at most. |
| Can failover move a specialist to another model? | Only to a configured model with its own passing report for that agent. | Evidence is per model (HA-10 K2). |
| How do tests of billing, summary and reminder enable those agents before #167 lands? | Through the real report trust boundary with a test-only placeholder suite passed to the gate's `suites` seam (a constructor argument, not configuration). Once #167 registers real suites, the real suite replaces the placeholder. | No deployment bypass; the same record, hash, and eligibility code runs. |
| Synthetic evidence? | Labelled `mode: "synthetic"` with model `eval-synthetic/scripted`; recording refuses both. | Must stay distinguishable from a real provider gate. |
