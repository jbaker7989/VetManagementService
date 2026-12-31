# speckit.clarify

Inputs were the live issue, spec, remediation plan, and existing claim, proposal and recovery implementations. The Specify 1.0.13 artifact inventory exposes this agent action. No CLI workflow is installed, so the worker applies the agent action in this checkout.

- AC1, AC3: Check the clinic authority's current open job, claim token, live lease, visit, specialist, trigger, and admitted run under the serialized writer. PostgreSQL uses its database clock and SQLite uses the shared host clock, including the job state's injected clock in fixtures.
- AC2, AC7: If an insert already committed, B adopts that run's proposal and repairs its missing creation evidence and link. An already durable success is reused. An abandoned attempt with no audit still owes its #257 evidence before the next result. A stale worker records no publication outcome.
- AC3, AC7: Cancellation of a prior draft remains a separate operation before replacement. A worker must hold the live claim when taking the prior row and writing its cancellation evidence. Atomic replacement is #344.
- AC4–AC6: Outside a write lock, B can complete before A resumes. Inside the serialized writer, B must wait or observe the committed result. Tests release promises explicitly and inject expiry using the authority's clock.
