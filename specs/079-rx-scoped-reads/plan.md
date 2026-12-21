# Implementation plan

Read the constitution, round-two plan and issue first. Write a fake-session
cross-patient disclosure regression before implementation, plus unit tests for
lookup guards, real SQLite integration for durable denials and HTTP end-to-end
coverage for screening and data isolation. Run and record failures first.

Add an Rx-only consult option to createVetTools; copy trusted identifiers at
construction, validate lookup selectors before touching the store, and default
missing selectors to the bound patient. Use the existing workflow toolStart /
toolOutcome path for refused calls; fail closed if auditing fails. Pass the
scope from createRxAgent. Screen the question in the Ask Rx route before consult.

Authorized files: lib/tools.js, lib/rxAgent.js, Ask Rx route in server.js,
tests and this spec directory. Coordinator authorization msg_1dd6df850945 permits
only adding out_of_scope to METADATA_REASONS in lib/auditEvents.js (the actual
reason vocabulary location). No other workers' contracts are implemented.

Checklist/analyze: every AC maps to tasks/tests; no new route, schema change,
external dependency, model call or clinic memory edit. Verify npm test, both
required replay commands and diff hygiene, then converge and one local commit.
