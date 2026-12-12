# #23: Reject ambiguous duplicate stored identifiers

Issue: https://github.com/jbaker7989/VetManagementService/issues/23

## Requirements and acceptance
- AC1: Reject duplicate IDs within each patient or visit collection and accept supported unique legacy IDs.
- AC2: Real file-backed checkReady fails on duplicate input without mutating retained data.
- AC3: Normal HTTP /health and /readyz fail generic503 and recover after repair; /livez remains healthy.

The normative architecture, edge cases, recovery and identity boundaries are in docs/product/02-planning-and-alignment/cycle-1-audit-development-plan.md and three-cycle-shared-contract.md. Preserve OIDC and local/cloud portability. Three distinct new unit, real integration and normal-entry E2E tests are mandatory. No production completion claim before integrated gates and independent review.
