# #249 converge

**Branch:** `r22/249-audit-tracker-eviction`, based on `r22/plan` (`8aeeea2`).
**Commits:** the Spec Kit record and reproduction; `test: red tests for #249`; the fix; the evidence.

## Reproduction (base `8aeeea2`)
`node specs/249-audit-tracker-eviction/evidence/reproduce.mjs` → `{"trackerMaps":1,"keys":1000,"liveWindows":0}` (`evidence/reproduction.log`). The issue's mechanism is confirmed: keys are filtered only on a repeat touch, so 1,000 turned-over sessions leave 1,000 expired keys. The red unit test observes the same thing through the real `Map`: `actual: 1000, expected: 1`.

## Acceptance criteria
| AC | Result | Unit | Integration | End-to-end |
| --- | --- | --- | --- | --- |
| AC1 bounded eviction; state bound at peak cardinality; per-request work bound | Met. Touch-ordered `Map`; each touch sweeps at most 32 keys from the oldest end and stops at the first live key; cap `maxTrackedKeys` (10,000, `VET_AUDIT_TRACKER_MAX_KEYS`) with oldest-touched eviction; at most `threshold + 1` stamps per window; each scrape runs one more bounded sweep | turnover (1,000 sessions → ≤ 1 key, 0 after a sweep); per-call bound and drain in ceil(n/32) calls; hard cap and cap = 1; settings and metrics families | 40 sessions through the HTTP chat route and real `lib/tools.js` tools → ≤ 1 key, ≥ 39 expired evictions | spawned `node server.js`: 12 sessions over a cap of 8 → `vet_audit_tracker_keys ≤ 8`, evictions ≥ 4 |
| AC2 thresholds and separation unchanged; boundary and quiet period documented | Met. Thresholds 20 and 5, kinds, sessions and alert fields unchanged; alert on every call over the threshold. Boundary: a stamp exactly `windowMs` old is outside (unchanged). Quiet period: expired stamps never count; keys drain 32 per call or scrape (`spec.md`, `clarify.md` C5, C6, C8) | thresholds and separation; boundary at 99/100 ms; six-hour quiet period; backwards clock | the heavy session's 21st read raises exactly one `bulk_reads` with `threshold: 20`; no turnover session alerts | the tracker reaches 0 keys after the window passes; the heavy session's `bulk_reads` line appears once with `threshold: 20`, `windowMs: 4000`, no record value |
| AC3 the three levels | Met | `test/audit-tracker-eviction-unit.test.js` (8 tests) | `test/audit-tracker-eviction-integration.test.js` (1) | `test/audit-tracker-eviction-e2e.test.js` (1) |

## Evidence
- `evidence/red.log`: the 10 new tests on the base, 0 pass, 10 fail. Each fails on the defect or on the missing bound or metric: the real map holds 1,000 keys, the exposition has no `vet_audit_tracker_keys`, `trackerStats`/`sweepTracker` are absent.
- `evidence/green.log`: 10 of 10 pass.
- `evidence/gates.log`: 149 existing tests of the touched modules (147 pass, 0 fail, 2 PostgreSQL-only skips); the audit gate passes; `git diff --check r22/plan...HEAD` is clean.
- Mutation (local only, not committed): removing the sweep's `recent.delete` turns 7 of the 10 new tests red, at all three levels.
- Trailing whitespace from node's reporter was stripped from `red.log` and `green.log` after the red commit, so `git diff --check` passes. No other byte of the logs changed.

## Files changed
- `lib/audit.js` (working area): the bounded tracker, `trackerStats()`, `sweepTracker()`, `AUDIT_TRACKER_DEFAULTS`, `auditTrackerSettings(env)`.
- Outside the working area, needed for AC1 and AC3 observability: `lib/metrics.js` (`auditTrackerFamilies`); `server.js` (`start()` reads the two settings, and the scrape sweeps and appends the families); `docs/devops/metrics.md`; `.env.example`.
- No behaviour-digest input changed (`lib/tools.js`, prompts, skills, `agent-home/settings.json`, `lib/rxAgent.js`, `lib/rx/`).

## Not done or left open
- The MCP stdio server (`agent-home/mcp/server.js`) keeps `createAudit`'s defaults. It is now bounded by them, but it does not read `VET_AUDIT_*` and has no metrics scrape, so its expired keys drain only on later tool calls. Low severity.
- A cap eviction drops a live window, which delays that session's alert (clarify C7). It is counted. Low severity.
- `sessionId` undefined still maps every sessionless call to one shared key, as before. Not in scope. Low severity.
