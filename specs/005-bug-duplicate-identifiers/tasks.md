# Tasks #23

- [x] Read issue, constitution and committed shared contract.
- [x] Map AC1–AC3 to named new unit, real datastore integration and normal-entry E2E tests (table below).
- [x] Add tests before code and capture expected RED evidence (`three-cycle-evidence/cycle1-bug23-red.log`).
- [x] Implement ACs in `lib/storedRecords.js` with generic, value-free errors.
- [x] Run focused green checks and record exact command/count/log evidence (`three-cycle-evidence/cycle1-bug23-green.log`).
- [x] Reconcile checklist, analysis and converge with implementation.
- [ ] Codex independently runs integrated focused, full Node and Docker suites.
- [ ] Update issue Done with evidence, then independent Claude review/fix gate.
- [ ] Final cycle commit and ordinary push verified against remote SHA.

## AC-to-test map (file `test/duplicate-identifiers.test.js`)
| AC | Level | Test name | Boundary |
|---|---|---|---|
| AC1 | Unit | `#23 unit: validator rejects duplicate patient and visit IDs, keeps unique legacy and cross-collection IDs` | `validateStoredCollection` in isolation |
| AC2 | Integration | `#23 integration: real file-backed checkReady rejects duplicates without changing data, then recovers` (subtests `duplicate patients`, `duplicate visits`) | real `createStore` over legacy JSON files on disk |
| AC3 | E2E | `#23 e2e: node server.js reports /readyz and /health 503 on duplicate IDs, /livez 200, repaired data ready` | spawned `node server.js` process with `VET_DATA_DIR`, real HTTP via `fetch` |

Existing regression coverage that supplements: `test/stored-records.test.js`, `test/health.test.js`.
