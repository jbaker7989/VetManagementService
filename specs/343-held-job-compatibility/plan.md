# Implementation plan

Base the change on #344 at `62835829481b1b6f5368b4ce9705cc4ed2ecfa70` and compare against main at `8a38a5cb3c1a2337380720f1bf13e85e6bf874c7`.

Reuse the #342 activation view inside the #261 switch writer before it saves Pause, queues any changes or appends the success event. Report availability through GET /api/agents and disable Pause in the admin selector while activation is pending. Treat the writer check as authoritative if the UI's view is stale. Other switch requests follow the existing rules. Keep the job representation and #344 proposal transaction intact.

Declare `agentHopWritesReady()` in the shared transaction port. SQLite reports ready because it uses a single-host authority. PostgreSQL reads the activation view on the caller's transaction handle. Exercise both adapters through the inventory fixture and check the PostgreSQL gate through the actual activation transition.

Use the existing #342 disposable PostgreSQL authority and child-process fixture. Load the actual old store, durable state, and worker from the pinned worktree. Verify that its unfiltered claim would take a held payload, its authorized live session blocks activation, its real run path is fenced after activation, and a bridge rollback still passes held work. For the current worker, use scripted model output and verify persisted proposal and attempt evidence. Run #261, #340, #341, #342 and #344 regressions alongside the new tests.
