# Converge #25

Lane result (Claude worker, branch jbaker7989/c2-clinic-config from 204a2d2). Coordinator-run integrated tests and the subsequent independent Claude review remain mandatory and are NOT claimed here.

## Environment
macOS (darwin), Node v24.20.0, npm 12.1.0. Synthetic fixtures only; logs contain no tokens or secrets.

## RED (before production change)
`node --test test/bug25-clinic-binding.test.js` -> 5 tests, 0 pass, 5 fail. The HTTP integration test failed with `200 !== 503` for anonymous `GET /api/patients` on a north-bound volume, and the spawned `node server.js` E2E failed with `200 [{"id":"p-0001","name":"Bound Synthetic ...` (the reported disclosure). The unit and store tests failed because the guard module and `getClinicBinding` did not exist. Log: `docs/product/02-planning-and-alignment/three-cycle-evidence/cycle2-bug25-red.log`.

## GREEN
- Focused: `node --test test/bug25-clinic-binding.test.js` -> tests 5, pass 5, fail 0. Log: `three-cycle-evidence/cycle2-bug25-green.log`.
- Lane full Node: `npm test` -> tests 200, pass 200, fail 0 (cycle1 baseline 195 + 5 new). Log: `three-cycle-evidence/cycle2-bug25-node.log`.
- Docker (`npm run test:docker`) and browser (`QA_CHROME=... npm run test:browser`) not run in this lane; the coordinator runs them on the integration.

## AC verdict
- AC1 met for HTTP (anonymous, machine-credential and mismatched-clinic deployments all 503 with no protected bytes and no disclosure event). MCP stdio is covered once #17 calls the shared guard.
- AC2 met: `/readyz` and `/health` 503 `{status:"unavailable"}`, API 503 `Clinic storage unavailable`, `/livez` 200; the matching deployment is ready, its machine reader gets 200, unauthenticated staff still get 401.
- AC3 met: an unbound local volume is ready and serves anonymously and is never bound; marker and SQL identities are read from storage after close/reopen, and a deleted marker, copied marker, or malformed marker cannot erase or override the SQL binding.

## Residual limits
- MCP stdio startup still binds only when configured until #17 integrates the guard call (owned by #17).
- A valid marker on a volume with no database yet still triggers the one-time legacy import on inspection (attributed to the storage-migration system actor under the marker's clinic, not anonymous); service is then refused.
- Unconfigured processes pay one marker `lstat` plus one metadata read per protected request.
- `store.checkReady` and `bindClinic` are unchanged (outside this lane's ownership).
