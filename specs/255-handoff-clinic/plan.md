# Plan for #255

[Issue #255](https://github.com/jbaker7989/VetManagementService/issues/255) · [Story spec](spec.md) · [Parent plan](../056-agent-handoffs/plan.md) · [Historical evidence](../056-agent-handoffs/converge.md#review-follow-up-coordinator-findings-13-bugs-254-and-255)

Work from `ea6a8b47b040fc4ed9f3f0a5d467e31d0773a0b2`. The Round 17 bug guard at `619361f` allowed absent clinic identity. Replay that guard in a disposable checkout while retaining the integrated #254 snapshot. Separately run the same tests on the unmodified candidate to verify the configured gate and probe a bound store with missing or stale engine configuration.

| Criterion | Boundary and evidence |
| --- | --- |
| AC1 | Trace `createHandoffs().hop()` through `authorizeHandoff`, `refused`, and the datastore's audit boundary. The current datastore exposes its trusted binding through `getClinicBinding()`. A confirmed gap here belongs in the engine, which must resolve the clinic before authorizing any hop and use the same clinic when deciding refusal attribution. Check for zero outbound messages and calls. |
| AC2 | Preserve the roles and trigger checks in `initiatorMayUse`, the #254 normalization and frozen snapshot, and support for unbound local operation. Check allowed staff and system service as separate controls and read linked durable messages and audit events. |
| AC3 | Parameterize policy cases in `test/agent-handoff-unit.test.js`. Use each real authority in `test/agent-handoff-integration.test.js`, explicitly bind the store, and measure calls and durable rows. In `test/agent-handoff-e2e.test.js`, close a visit via staff OIDC and HTTP approval and use the real worker loop with a scripted runner. Verify admission failure and owed audit for the foreign worker, handoff refusal for the missing clinic, and visible draft for the valid worker. |

Only change production logic for an observed failure. Reuse the datastore binding API, actor vocabulary, and audit schema. Account for the foreign worker's pre-handoff audit debt in the regression without redesigning #257 recovery.
