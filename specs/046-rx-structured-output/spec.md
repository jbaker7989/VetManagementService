# #46 MA-04: Structured Rx recommendations

Issue: https://github.com/jbaker7989/VetManagementService/issues/46
Binding plan: docs/product/02-planning-and-alignment/plan-issues-44-46-47.md (#46 and shared contract).

The model proposes structured FDA catalog options; code decides which options can be disclosed.
Acceptance criteria:

1. Publish a Zod schema for the shared recommendation object and accept bare JSON or one json fence only.
2. Reject and count options with fabricated citations, wrong species, mismatched names/flags or nonverbatim quotes; whitespace alone may differ.
3. Retry whole-response failures once in the same session, then return only the unverifiable failure contract.
4. Withhold rejected options and record rejection counts/reasons in protected A2A evidence and linked run audit metadata.
5. Store raw responses and validation results before disclosure, including retries and terminal failures.
6. Test every planned adversarial case using synthetic fixtures and fake sessions; cover unit, integration and the consultation tool entry point.

Successful consults return `{ ok: true, conversationId, recommendation, answer }`; failures return
`{ ok: false, code, message }` with optional role-denial flag. Answer rendering is deterministic.
No model calls, environment secrets, prescribing decisions, or changes to clinic-owned Rx AGENTS.md.
