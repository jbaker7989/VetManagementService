# Tasks for #254

[Issue #254](https://github.com/jbaker7989/VetManagementService/issues/254) · [Spec](spec.md) · [Plan](plan.md)

- [x] T01 · Compare AC1–AC4 with the issue, candidate history, and parent coverage. Record the clarify decisions in the spec and review the [requirements checklist](checklists/requirements.md).
- [x] T02 · Analyze spec, plan, and tests against the constitution. The parent unit stops at reference equality on the pre-fix version. The integration case uses an unbound store and checks partial attribution. The parent E2E closes the visit through the store. T03–T05 cover the missing behaviors while retaining the existing fixture boundaries.
- [x] T03 · AC1/AC2, unit in `test/agent-handoff-unit.test.js`. Change the caller's role after creating the root and show that a veterinarian-only hop is still refused. Verify the frozen copy, omitted scopes, and original refusal attribution.
- [x] T04 · AC1/AC3, integration in `test/agent-handoff-integration.test.js`. Test clinic-bound SQLite and PostgreSQL with a permitted chain and a denied hop. Assert all four actor fields and the run ID on every message and its linked audit, and check the denial audit and absence of a denied hop message.
- [x] T05 · AC1/AC4, E2E in `test/agent-handoff-e2e.test.js`. Approve the visit close through authenticated HTTP and exercise the scheduled worker. Verify a listed but unauthorized Rx hop never reaches the runner and that the HTTP draft and conversation evidence stay tied to the workflow run.
- [x] T06 · Replay historical evidence, record the isolated snapshot-only red check, and run the focused suite on the candidate with the fix. Change production only if an AC still fails. Record convergence and any pending gate in [converge.md](converge.md).
