# Apply agent switches across the open queue (#261)

[Issue #261](https://github.com/jbaker7989/VetManagementService/issues/261) · [Parent #58](../058-agent-switches/spec.md) · [Durable jobs #57](../057-durable-triggers/spec.md)

**AC1.** Off skips every live queued, deferred, or held job for the agent. Paused holds every live queued or deferred job. Resume restores held rows to their prior waiting state and preserves any future deadline. Other agents, expired rows, and admitted work keep their state.

**AC2.** No worker starts a fresh run after the clinic commits off, including a worker that already holds a reservation. A run admitted before the switch can finish and retain the existing disabled-agent draft mark. Recovery may still adopt a durable proposal from an earlier admitted run.

**AC3.** Cover cursor limits in unit tests, run multipage and admission-order tests against real SQLite and PostgreSQL 16, and cover authenticated admin switches and worker outcomes over HTTP.

**AC4.** The state, job changes, and audit count commit together. The count reflects rows changed by the switch itself. State pages and cursor progress bound the scan. A later failure rolls the entire switch back.
