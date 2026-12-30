# Plan

Use the existing durable cap+insert, proposal event append, proposal marker update, success attempt append, and job transition. Each commit is a linearization point under the same writer as takeover. The job's admitted run determines the draft ID and the recovery key. A new claimant can repair an insert or event already committed by an earlier claimant. Once success has committed, a recovery claimant reuses it and links the original run without a second success event. Recover older records through the existing scoped pending-row search and deterministic proposal-event lookup.

Pass the publication identity from the worker through the approval gate, pending store, state and audit interfaces. Guard cancellation's take and terminal evidence together, keeping cancellation separate from replacement. Resolve approval callbacks only after their durable result is confirmed. A lease refusal stops publication and leaves the owed audit to the current claimant. Preserve ordinary model retry handling and the existing switches, review paths and turn fences. Retryable PostgreSQL failures reexecute the check using a fresh transaction. SQLite writers serialize via BEGIN IMMEDIATE.

A legacy worker ignores this fence. Drain legacy proposal-producing workers before enabling the current publication path, as required by the remediation plan.
