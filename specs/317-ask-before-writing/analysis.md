# Cross-artifact analysis for #317

Compared the live issue and V7 finding to the spec, plan, tasks, requirements checklist and constitution. Specify CLI 1.0.13 exposes `speckit.clarify`, `speckit.checklist`, `speckit.analyze` and `speckit.converge` as agent actions. The checkout has no installed workflow.

| Acceptance criterion | Plan coverage | Verification |
| --- | --- | --- |
| AC1 | Require the grounded proposal and proposal-card guidance for both incomplete writes | T1 catches the reply-only regression. T2 checks real approval and persistence. T3 checks both scored cases through the isolated CLI. T4 verifies reference replay. |
| AC2 | Prepare the full-suite commands and compute the new digest locally | T5 records the digest and handoff. T6 remains blocked by the paid/live gate. |

The case format already supports ordered tool expectations, required phrases and forbidden writes. The model tool schemas and approval boundary already separate local entry from model arguments. The change can stay within the scenario and reference data while preserving the existing guards.
