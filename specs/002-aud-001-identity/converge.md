# AUD-001 S1 converge results

- Unit: `test/clinic-identity.test.js` — pass; staff, integration, system and anonymous identities, role/clinic validation, and duplicate subject/ID rejection.
- Integration and end-to-end: `test/audit-identity.test.js` — pass; clinic marker matching, mismatch readiness/API refusal, approved initiator/reviewer persistence, unauthenticated/spoofed identity refusal, real MCP stdio actor attribution, OIDC login, callback replay, logout, and invalid ID-token signature rejection.
- Full Node suite: `npm test` on Node 24 — 139 passed, 0 failed.
- Full Docker suite: `npm run test:docker` — 18 passed, 0 failed, 0 skipped; includes persistent-volume malformed-data recovery.
- `specify check` — pass; GitHub Spec Kit CLI and supported integrations are available.
- `git diff --check` — pass.
- `npm audit --omit=dev` — 18 advisories in the production dependency tree (3 critical, 7 high, 7 moderate, 1 low); `openid-client@6.9.1` was not listed. Broad fixes would update unrelated dependencies, including a breaking agent SDK change, so this remains a separate dependency-hardening task.
- Operational limit: process-local OIDC sessions require a single web instance until a shared session store is implemented. No real provider, clinic staff map, production secret store or clinic data volume was provisioned in this change.
