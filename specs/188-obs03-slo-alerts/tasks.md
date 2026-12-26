# Tasks: #188 OBS-03

Legend: [x] done. Each test task names the criterion it proves (constitution III).

## Spec and red
- [x] T1 spec.md (issue I1/I2 verbatim, plan AC1a/AC1b/AC2, coordinator F1/F2), clarifications, plan.md, this file, checklist.md.
- [x] T2 Rule unit tests `deploy/prometheus/tests/vetscribe-slo.test.yml` (AC1a, F1): fast burn fires and resolves, 4xx and scrapes excluded, 4xx not counted as success, streamed turn failures count, medium and slow burns, low-traffic floor, no data (all down, none configured), synthetic probe, model availability, distinct read/mutation/p99 latency thresholds with model-time routes excluded.
- [x] T3 Rule unit tests `deploy/prometheus/tests/vetscribe-ops.test.yml` (AC1b, F2): duplicate clinic-wide gauges not summed, approval 1800 s boundary and critical, failed draft jobs rise/clear and many, archive, catalog and snapshot boundaries, transient and single-replica source down, audit chain failed/stale/missing, other check failed, probe absent, TLS 14 d boundary and 3 d, unreadable certificate, credential expiring/expired, invalid inventory.
- [x] T4 Node unit tests `test/obs03-slo-alerts-unit.test.js` (AC1a, AC1b, F1): runs T2/T3 with promtool; generator output equals the committed file; `le="0.3"` bucket; turn outcome vocabulary and zero initialisation; model availability gauge and derivation; probe config strictness, inventory secret refusal, PEM expiry, probe exposition without URLs, paths, argv, errors or secrets.
- [x] T5 Integration test `test/obs03-slo-alerts-integration.test.js` (AC1, AC2): promtool check; real Prometheus loads the actual rules, scrapes two replicas and the probe (real `scripts/restore.js verify`); recorded SLI and gauge series, depth 1 not 2, every rule healthy, every alert's runbook link resolves to a section naming it with exactly three first checks.
- [x] T6 End-to-end test `test/obs03-slo-alerts-e2e.test.js` (AC1, AC2, F1): spawned server and probe, real Prometheus with the real rules (`for:` shortened, asserted); burn, turn, model, approval, audit chain, TLS and credential alerts fire; approval, audit chain, TLS, credential and model alerts resolve after recovery; no identifiers or paths in either exposition.
- [x] T7 Red run recorded in `evidence/red.log` before implementation.

## Implementation
- [x] T8 `lib/metrics.js` bucket, turn counter, model gauge; `server.js` two touch points (F1, AC1a).
- [x] T9 `scripts/generate-slo-rules.js` and the generated SLO rules (AC1a).
- [x] T10 `deploy/prometheus/rules/vetscribe-ops.rules.yml` (AC1b).
- [x] T11 `lib/opsProbe.js`, `scripts/ops-probe.js`, examples (AC1b, AC2).
- [x] T12 `docs/devops/slo-alerts.md`, `docs/devops/on-call-runbook.md`, pointer in `metrics.md` (AC2).

## Green
- [x] T13 Targeted tests and OBS-01 regression tests green; results in `evidence/green.log` and `converge.md`.
