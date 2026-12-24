# Plan

Clarify: K3 resolves office base, credit balances and reason bounds. No outstanding product questions.
Checklist: validate signs/reasons/whole cents at all input boundaries; calculate totals using cents after office-charge replacement; preserve legacy reads; escape UI text.
Analyze: billing helpers are shared by schema and store; CostEntry feeds both tools and MCP. Existing approval diff already calculates the final cost list. Render summaries from that list without changing the gate or storage port. Keep authority callbacks synchronous (K4).

Write unit, integration, system e2e and browser tests first and retain failing evidence. Implement only the authorized billing, CostEntry, applyVisit costs path, cost rendering and one brain instruction line. Run all required suites and converge before the single local commit.
