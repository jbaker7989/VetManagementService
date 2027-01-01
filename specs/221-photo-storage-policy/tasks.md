# Tasks · #221

| Task | Work | AC |
| --- | --- | --- |
| T01 | Read the live issue and repository constraints. Write specification, plan, clarification, checklist and analysis. | AC1–AC6 |
| T02 | Unit: validate required contract fields, allowed formats, numeric limits and their relationships. Reject local disk. Record red before implementation. | AC1–AC3 |
| T03 | Integration: check the ADR choices against the deployment Compose config and `.env.example`, including negative cases for limit, retention and AI drift. Record red before implementation. | AC1–AC6 |
| T04 | E2E: run `npm run --silent check:photo-policy` and assert the reported policy and missing owner gate. Verify failure does not disclose local paths. Record red before implementation. | AC1–AC6 |
| T05 | Publish ADR and its structured contract, add the documentation-only deployment reference and wire the policy check. | AC1–AC6 |
| T06 | Verify policy and relevant docs gates. Record evidence in converge, update round progress, and open a PR. | AC1–AC6 |
