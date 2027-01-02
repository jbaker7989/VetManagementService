# Requirements checklist for #167

- [x] Each AC maps to at least one requirement (AC1: R1, R5–R7, R9. AC2: R2–R4, R8. AC3: R10).
- [x] Each requirement is testable, with a named test in tasks.md.
- [x] The three test levels are listed (unit T2, integration T3, e2e T8) and mapped to ACs.
- [x] The shared-file boundary with #163 is stated (spec "Shared contract", plan "Integration commit").
- [x] Only synthetic data. No paid provider calls. No staging changes.
- [x] Zero tolerance for fabricated facts in summaries and reminders is a code-fixed gate, not a tunable threshold.
- [x] Model-agnostic expectations (R9), so the same cases serve the live reports.
- [x] Out of scope is explicit: the validator bug is filed by #163, and live evidence needs an authorized provider.
