# Requirements checklist: #163

- [x] Every issue acceptance criterion maps to requirements (AC1: R1–R10; AC2: R11–R16; AC3: R17–R18).
- [x] Each AC maps to at least one new automated test (plan test table).
- [x] Thresholds and the under-triage denominator are defined (R13–R16).
- [x] Fail-closed behaviour defined for already-enabled, drifted, manual, automatic and fallback paths (R8, R9).
- [x] Tenant, model and agent isolation of evidence defined (R6).
- [x] Synthetic evidence is distinguishable and unrecordable (R5).
- [x] No deployment bypass: the only test seam is a constructor argument (clarify).
- [x] Synthetic data only; no paid provider calls.
- [x] Out-of-scope items listed (#167 suites, real clinic evidence).
