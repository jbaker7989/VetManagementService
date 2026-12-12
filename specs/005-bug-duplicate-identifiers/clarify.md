# Clarifications #23

Parent authorizes dependency-gated parallel implementation against committed contracts. Identity remains OIDC plus configured machine/system actors, one clinic per volume. Node24 is required. Local files are never claimed as independent immutable storage. Cycle-one scope has no retention approval dependency. Specific implementation questions go to coordinator; revise assumptions here before proceeding when they affect acceptance.

## Resolved during implementation
- Q: What counts as a duplicate? A: Exact `===` string equality within one collection, because lookup and update use `===`. `P-0001` and `p-0001` are distinct and stay valid.
- Q: Do patient and visit IDs conflict with each other? A: No (coordinator brief). Each collection is validated independently.
- Q: Should mutation methods reject duplicates? A: Not in this lane; `lib/store.js` is #15-owned. Readiness fails closed so probes stop routing traffic, and #15's canonical import must reuse the validator. Recorded as a limitation in converge.md.
- Q: Which E2E entry point? A: The real `node server.js` process in local anonymous mode (no `VET_CLINIC_ID`), with `VET_DATA_DIR` pointing at a synthetic temp directory. This is the normal deployment entry point and avoids in-process injection.
- Q: How do tests stay valid after #15 moves authority to a DB? A: They seed only legacy JSON (the normal initial import input) and assert through the validator, `createStore`/`checkReady` and HTTP; none read projection files as authority after startup, except the AC2 no-write check on the legacy input itself.
