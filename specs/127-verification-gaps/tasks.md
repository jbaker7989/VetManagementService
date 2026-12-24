# Tasks and acceptance mapping

- [x] Read constitution and issue; clarify/checklist/analyze (AC1–7).
- [x] Unit: remote MCP identity validation, safe failure modes (AC3).
- [x] Integration: rxAdmin append failure remains 403 (AC4); authenticated HTTP identity (AC3).
- [x] E2E: OIDC claim rejections and acceptance negative controls (AC1); real stdio spoofed arguments with SQLite evidence (AC2); startup identity match/refusal (AC3).
- [x] HTTP readiness matrix: both methods/aliases/collections and UPDATE/pre-cutover repair (AC5).
- [x] Bounded post-repair retry helper and regressions (AC6).
- [x] Setup and post-cutover repair documentation (AC3,7).
- [x] Required full, replay, Rx, browser and five-run stability checks; converge, commit, push and PR.

Failing-first evidence:

- Rx HTTP integration: 0/1 passed before implementation; GET denial returned 500 instead of 403 when append threw. After using httpAudit.record, GET and PUT both remain 403, with two attempted appends.
- MCP validator export was absent initially. With an empty implementation to load the file, 0/3 new tests passed: the unit validator made no request, HTTP /api/me supplied no integration identity, and real stdio startup wrongly succeeded with a mismatched ID. All three passed after implementation. Final mismatch coverage uses the real clinic-scoped API and checks the value-free stderr refusal plus no additional workflow run.
- OIDC negative controls: before extending the provider, all five new tests received valid unchanged claims and failed with 302 instead of 401 (0/5 passed). With claim overrides enabled, all five reject with 401, issue no staff cookie, permit no authenticated read and persist no successful login. No production authentication check was weakened or changed.
- The retry tests first failed because the helper did not exist; new unit tests prove stale 503 responses are retried and persistent failure reaches the bounded deadline. Readiness matrix tests passed against existing server behavior; no readiness implementation change was necessary.

Coverage: one new identity-validator unit test, two retry-helper unit tests, new HTTP identity and Rx failure integration tests, five OIDC callback e2e tests, one new real SDK startup e2e test, 20 HTTP/SQLite/legacy readiness matrix tests replacing the single null-row test, and strengthened persisted MCP identity assertions. Net addition: 30 automated tests.
