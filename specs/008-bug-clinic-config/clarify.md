# Clarify #25

Cycle2 selects17/19/25 after cycle1 independent review;25 outranks24 due authentication bypass. No permission prompt is needed to preserve existing clinic binding. Parent approved dependency-gated parallel work, not weakening AC. Archive retention remains unapproved. Run/query identity is server-derived, and local mode gets no history permission. Use precise additive interface/section ownership in cycle2 plan. Resolve genuinely blocking ambiguity with coordinator before code.

## Resolved during implementation (no coordinator decision needed)
- Missing marker with SQL binding: treated as bound (refused unless the matching clinic is configured, which repairs the marker). Rationale: AC3 "absent metadata must not silently erase a binding".
- Unconfigured processes re-check the binding on every request rather than caching, so a volume bound later by another process stops anonymous service at once.
- Refusals while the durable audit is unavailable: request-guard denials (e.g. a wrong Host) still answer 403/401 with no protected bytes; their durable record fails because the audit append also runs the guard. This is consistent with the cycle1 "no durable record -> no protected bytes" rule.
