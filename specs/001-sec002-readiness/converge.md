# SEC-002 converge results

- Unit: `test/stored-records.test.js` — pass.
- Integration: `test/health.test.js` — pass; malformed patient and visit rows each fail `/readyz` and `/health` for GET and HEAD, `/livez` remains `200`, repair restores both aliases.
- End-to-end: Docker acceptance — pass; volume-backed malformed rows fail readiness, liveness stays `200`, repaired rows become ready and are served by `/api/patients` without restart.
- Full Node suite: `npm test` on Node 24 — 139 passed, 0 failed.
- Full Docker suite: `npm run test:docker` — 18 passed, 0 failed, 0 skipped.
- `git diff --check` — pass.
