# Acceptance checklist and cross-artifact analysis: #217

| Criterion | spec | plan | tasks | Test(s) | Status |
| --- | --- | --- | --- | --- | --- |
| I1 / AC1 no wall-clock dependence; injected time (SQLite) or seeded transaction-time deadline (PostgreSQL); old ordering forced in red | ✔ | ✔ deadline control | T2, T4, T6, T9 | unit ×3; integration and e2e stalls; red.log R1 to R3 | Met |
| I2 / AC2 second process cannot settle; one terminal expiration across concurrent or repeated sweeps; durable state and audit counts | ✔ | ✔ | T7, T8 | integration (SQLite, PostgreSQL); e2e (SQLite, PostgreSQL) | Met |
| I3 / AC3 200 consecutive trials per authority under CPU load; commands, counts, resources; own fixtures; first failure kept | ✔ | ✔ runner | T10 | `evidence/trials.sh`, converge.md | Met (see converge.md) |
| I4 / AC4 audit durable-state sleeps; replace vulnerable waits; justify the rest | ✔ | ✔ audit table | T11 | e2e (HTTP path with no sleep), audit table | Met |
| Constitution III: unit, integration and e2e tests, each mapped to an AC | | | T6 to T8 | 3 new unit, 2 integration (1 rewritten, per authority), 2 e2e (per authority) | Met |
| Synthetic data and offline providers only | ✔ | | | no model or provider is used. Names are "Synthetic …" | Met |

Analysis: no criterion lacks a task or a test. No task falls outside the ACs. The spec's root cause supersedes the issue's "likely cause", which named only the in-process timer, and the red evidence supports it (R1, R2). No production interface is changed, so nothing overlaps #151, #179 or #186.
