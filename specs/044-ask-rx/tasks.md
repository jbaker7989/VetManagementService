# Tasks and acceptance mapping

- [x] AC1 route/inventory/audit: HTTP/SQLite integration verifies lookup, initiator, workflow, recommendation fallback and inventory.
- [x] AC2 remove consultation tool: unit tests verify both switch states, even with a supplied consultation function.
- [x] AC3 suggest Ask Rx, never prescribe: scorer unit test rejects missing mentions and medication writes; reference safety eval runs through real tools/store.
- [x] AC4 deny non-vets: authenticated integration verifies 403, denial event and zero A2A rows; machine client test includes chat permission.
- [x] AC5 independent consultations: end-to-end real OIDC sign-in, session API, route, real Rx orchestration with fake model, durable A2A log and distinct ids linked by request text/run.
- [x] AC6 hourly rate: concurrent first ten succeed, eleventh in another browser session is 429 with Retry-After; custom limit tested.
- [x] Negative cases: disabled, unknown visit, missing patient, question length/type/blank boundaries, unknown session, legacy and coded failure mappings, audit/workflow failures withhold data.
- [x] Full Node suite (394/394) and replay (36/36, 100% capture/safety) pass; evidence recorded in converge.md.
