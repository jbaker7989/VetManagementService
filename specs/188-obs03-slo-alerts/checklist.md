# Requirements checklist: #188 OBS-03

Spec Kit checklist pass over `spec.md` (requirement quality) before implementation, re-checked at converge.

## Completeness
- [x] Every issue alert family (I1) has a rule: availability burn, latency burn, approvals, failed draft jobs, archive backlog, catalog age, snapshot age, audit chain verification, certificate expiry, credential expiry.
- [x] Model unavailability is covered both by traffic (failed streamed turns, F1) and without traffic (`vet_model_available`, C8).
- [x] Low-traffic (C5) and no-data (C6) behaviour is defined for every SLI.
- [x] Every alert has a runbook section with exactly three first checks (I2, AC2).
- [x] Installation, expected job names and labels, thresholds, failure behaviour and a local verification command are documented (AC2).
- [x] Operators are told how to supply expiry times from authoritative systems (AC1b).

## Clarity
- [x] The SLI numerator, denominator and exclusions are explicit (C2), including why 4xx is excluded and how `tool_limit` is treated.
- [x] Read and mutation latency thresholds are distinct and tied to ADR numbers (C4), with the histogram bucket each uses.
- [x] Thresholds are numeric with `for:` durations (C10, slo-alerts.md table).
- [x] Severity vocabulary is fixed (`page`, `ticket`).

## Consistency
- [x] Metric names match the OBS-01 contract (`docs/devops/metrics.md`); the three additions are listed there.
- [x] Clinic-wide gauges use `max`, process counters use `sum`, probe gauges use `min` for expiry/integrity and `max` for readiness (C9).
- [x] No required rule depends on PostgreSQL pool or retry counters (F2, #236).
- [x] Source-down alerts tolerate transient `source_up 0` (F2, #237).
- [x] #188 docs are separate from the #211 storage cutover instructions; `server.js` changes avoid #191's header wiring.

## Measurability
- [x] Each criterion maps to at least one unit, integration or end-to-end test (`tasks.md`, `converge.md`).
- [x] Boundaries are tested on both sides (1800/1801 s, 26 h, 180/181 d, 14 d).

## Safety and privacy
- [x] No credentials, path parameters, URLs, argv, error text or clinical identifiers in labels or values (probe and app tests).
- [x] The credential inventory refuses secret-shaped keys; config errors echo no input.
- [x] Fixtures are synthetic and local (temp volumes, stub providers, generated certificates); no live infrastructure.
