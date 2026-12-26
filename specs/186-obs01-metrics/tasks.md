# Tasks: #186 OBS-01

Legend: [x] done. Each test task names the AC it proves (constitution III).

## Spec and red
- [x] T1 spec.md (issue I1/I2 verbatim, plan AC1/AC2), clarifications, plan.md, this file.
- [x] T2 Unit tests `test/obs01-metrics-unit.test.js` (AC1, AC2): bounded labels, unknown-route bucket, measured zero vs missing, exposition escaping, enable switch, stateStats field allowlist.
- [x] T3 Integration tests `test/obs01-metrics-integration.test.js` (AC1, AC2): real HTTP + SQLite authority, approval queue and agent jobs, the real provider pool with a fake provider, scrape denial for anonymous/staff/wrong-scope/bad-token, PostgreSQL pool and retry counters and `stateStats` (when a PostgreSQL URL is configured).
- [x] T4 End-to-end test `test/obs01-metrics-e2e.test.js` (AC1, AC2): start the real server process, sign in staff, perform a normal request and a malformed one with synthetic identifiers, scrape as an operator (machine `metrics-read`), check families, nonzero values and the absence of identifiers.
- [x] T5 Red run recorded in `evidence/red.log` before implementation.

## Implementation
- [x] T6 `lib/metrics.js` recorder, exposition and durable gauge collection (AC1, AC2).
- [x] T7 `tx.stateStats` on both adapters; PostgreSQL `metrics()` and retry hook (AC1).
- [x] T8 `proposedAt` on proposals; provider pool and failover session observations (AC1).
- [x] T9 `server.js` HTTP middleware and `/api/metrics` route; `metrics-read` scope (AC1, AC2).
- [x] T10 `.env.example`, `docs/devops/metrics.md`, runbook pointer (AC1).

## Green
- [x] T11 Targeted tests green on SQLite and PostgreSQL 16; full `npm test`. Results in `evidence/green.log` and `converge.md`.
