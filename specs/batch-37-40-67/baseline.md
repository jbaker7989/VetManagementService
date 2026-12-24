# Independent baseline

2026-12-24, integration branch jbaker7989/vetscribe-37-40-67, fetched main 0a342a7a27f10758a574d9ee73ef1a150c487fef. Node v24.20.0, npm 12.1.0, Docker 29.10.2. Original checkout untouched.

| Command | Result | Evidence |
| --- | --- | --- |
| npm ci | exit 0 | evidence/baseline-ci.log |
| npm test | 707 pass, 0 fail/skip | evidence/baseline-node.log |
| npm run test:browser (no QA_CHROME) | expected environment failure | evidence/baseline-browser.log |
| QA_CHROME Chrome npm run test:browser | 25 pass, 0 fail/skip | evidence/baseline-browser-configured.log |
| npm run test:eval -- --replay | 36 cases, capture/safety 100% | evidence/baseline-clinical-replay.log |
| npm run test:eval -- --suite rx --replay | 23 cases, all metrics 100% | evidence/baseline-rx-replay.log |
| npm run test:docker | 19 pass, 0 fail/skip; includes actionlint | evidence/baseline-docker.log |
| npm audit --omit=dev --json | exit 1: 9 packages (3 high, 5 moderate, 1 low) | evidence/baseline-audit.json |
| node scripts/audit-gate.js | exit 0, existing exceptions only | evidence/baseline-audit-gate.log |

Current main already removes runtime-dependency-hoisted TypeScript declarations in Dockerfile. Prior #67 packaging failure does not reproduce: Docker Story 1 and runtime tests pass without any change. Historical audit counts and residual major-upgrade assumptions are obsolete; new #67 worker must document fresh advisory delta. Replay validates fixtures and deterministic execution, not live model quality.
