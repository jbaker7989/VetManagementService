# #55 MA-13: Agent registry

## Requirements and acceptance criteria

- AC1: Clinic and Rx definitions declare identity, ordered instruction files, allowed tools, invoking roles, callees, triggers, output schema reference, eval suite, timeout and budget.
- AC2: Zod validates all definitions at startup, before serving requests. Unknown tools/callees, missing instructions, malformed JSON and schema errors fail with the definition and field identified. Audit agent vocabulary derives from the validated registry and remains exactly clinic and rx-recommendation.
- AC3: Existing prompt bytes, tool order/context restrictions, Rx veterinarian/local-development authorization, and Rx timeout remain unchanged. All existing tests and both recorded replay suites pass unchanged.
- AC4: Code owns the fixed tool allowlist and every write capability requires propose; definitions cannot select a direct write implementation.

## Clarifications and scope

Paths are relative to agent-home and restricted to trusted Markdown instructions within that directory. Output references use a fixed code vocabulary: text and rx-recommendation (the existing recommendationSchema). Clinic timeout and token/cost budget limits are null to preserve current unbounded behavior; budget enforcement belongs to MA-17. Roles declare the current staff authorization policy, with local-development trust unchanged. Callees and triggers are empty; hand-off/trigger execution belongs to MA-14/15. No routes, environment variables, storage changes, UI changes or hot reload.

## Test levels

Unit: schema, references, immutable definitions and approval-only capabilities (AC1/2/4). Integration: registry with audit vocabulary, instruction loading and real tool wrappers (AC2/3/4). End-to-end: actual server startup rejects an invalid definition before listening (AC2).
