# Analysis (`/speckit.analyze`): #260
- Spec ↔ issue: I1–I4 verbatim; AC1–AC4 each trace to at least one I.
- Spec ↔ plan: FR1–FR4 map to D1–D5; no plan item without a requirement.
- Plan ↔ tasks: each D has an implementation task and each AC a test at three levels.
- Constitution: Spec Kit artifacts, test-first red recorded, three new tests (unit, integration, e2e).
- Scope: test helper and the HA-04 e2e only; no production code, shipped config or other story changed.
- Risk: Docker Desktop on Linux or rootless Docker need `VET_HA04_PROXY_NETWORK=bridge`; documented in the helper.
