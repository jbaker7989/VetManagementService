# Implementation plan

1. `lib/agents/events.js` derives events from the committed before/after pair; `lib/store.js` queues jobs in that transaction.
2. `agent_jobs` is one more durable-state table. SQLite creates it on open; PostgreSQL uses migration `005`, because `004` is taken by #138.
3. `lib/agents/jobs.js` claims, drafts, checks and parks. `lib/agents/specialists.js` holds each agent's input, validation and rules.
4. Drafts reuse the approval gate and queue. The gate gains a longer lifetime, a source digest and a vet-only rule for summaries.
5. Routes, worker start and stop, crash recovery, switches and re-run buttons in the UI.

## Analysis

- A deployment that already ran `005` must still apply `004` afterwards. The runner applies missing versions in any order and the two migrations are independent.
- The worker runs one job at a time per process, so many closed visits queue up instead of flooding the provider.
- Red flags ignore negation on purpose: "no seizures" still raises one.
