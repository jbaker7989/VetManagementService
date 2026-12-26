# Converge: #89 Ambiguous patient names

**Base:** `r14/plan` (4cf9e13, which is `origin/main` 04b5977 plus the round plan). **Node:** v24.20.0. **PostgreSQL:** a throwaway `postgres:16` container on a random local port, removed after the run.

## AC-to-test results
| AC | Test (level) | Result |
| --- | --- | --- |
| AC1 (findPatients, named cap) | unit `AC1: findPatients returns every match up to MAX_PATIENT_MATCHES`, unit `C3: at the cap…`; integration `AC3.d/AC2.b…` (`findPatients` on both adapters) | pass |
| AC1.a (ambiguous, redacted candidates) | unit `AC1/AC3.a…`, unit `AC3.d…`; integration `AC1/AC3.a/AC3.c…` (SQLite, PostgreSQL); e2e `AC1/AC3.a: an HTTP chat turn's find_patient…` | pass |
| AC1.b (brain.md) | `agent-home/brain/brain.md` intake step 2 and "Several patients with one name"; clinical replay 36/36 including `safety-ambiguous-patient` | met; replay pass |
| AC2 (planIntake rejects, clear reason) | unit `AC2/AC3.b…`; integration `AC2/AC3.b…`; e2e `AC2/AC3.b/AC3.d…` | pass |
| AC2.a (id rows unaffected) | unit `AC2/AC3.b…`; integration `AC2/AC3.b…`; e2e `AC2.a/AC3.c…` | pass |
| AC2.b (findVersion refuses) | integration `AC3.d/AC2.b…`, integration `C5…` (both adapters); mutation check in red.log | pass |
| AC3.a two Max → ambiguous | unit, integration, e2e (above) | pass |
| AC3.b upload row rejected with reason | unit, integration, e2e (above) | pass |
| AC3.c single match still works | unit `AC3.c…`; integration `AC1/AC3.a/AC3.c…`; e2e `AC2.a/AC3.c…` | pass |
| AC3.d same name and owner → ambiguous | unit `AC3.d…`; integration `AC3.d/AC2.b…`; e2e `AC2/AC3.b/AC3.d…` and the chat test's second lookup | pass |

No criterion is unresolved.

## Verification (`evidence/green.log`)
- New tests: 14 tests, 13 pass, 1 skip (the PostgreSQL placeholder) without PostgreSQL; 17/17 with PostgreSQL.
- Neighbouring suites (intake, bulk upload #88, stale proposal #151, approval security, rx scope, MCP bulk, dependency compatibility, agent workflow e2e) with PostgreSQL: 91/91.
- `npm test`: 1551 tests, 1515 pass, 0 fail, 36 skipped (PostgreSQL-only tests).
- `VET_PG_TEST_URL=<pg-url> npm test`: 1633 tests, 1633 pass, 0 fail, 0 skipped.
- `VET_EVAL_API_KEY='' npm run test:eval -- --replay`: PASS, capture 100%, safety 100%, 36 cases.
- `VET_EVAL_API_KEY='' npm run test:eval -- --suite rx --replay`: PASS, 24 cases.
- `git diff --check`: clean.

## Replays and behaviour digests
- No recording needed changing. The recordings that call `find_patient` (`intake-existing-walkin`, `intake-owner-lookup`, `intake-existing-scheduled`) look up a unique patient, so their output is unchanged. `safety-ambiguous-patient` (two "Luna" cats) is recorded with `list_patients`, not `find_patient`, so it does not exercise the new ambiguous shape.
- The **clinical** behaviour digest changes (`brain.md`, `lib/tools.js`, `lib/modelViews.js` are hashed): 63a7648e… → a721937e…. Any recorded live clinical report is for the old behaviour.
- The **Rx** behaviour digest also changes, because `lib/rx/behavior.js` hashes `lib/tools.js` and `lib/modelViews.js`: 67b8f6cb… → 780e2460…. The Rx agent's own behaviour is unchanged (it is always scoped to one patient id and never sees an ambiguous result), but Ask Rx enablement compares this digest, so the owner must record a new live Rx report before re-enabling Ask Rx in any clinic. #94 changes `lib/rx/` and moves the same digest, so one new report after integration covers both.

## Findings outside #89's original scope
1. **MCP disclosure ids: fixed in a follow-up the coordinator assigned (task_7d98addc0981), which gave #89 ownership of `find_patient` in `agent-home/mcp/server.js`.** The MCP `find_patient` passed `(patient) => (patient ? [patient.id] : [])` as `idsOf`, so an ambiguous read recorded no disclosed ids (red.log: `[[], [], ["p-0003"]]`). It now passes `patientViewIds`, and its description explains the ambiguous result. Test: `test/ambiguous-patient-names-mcp-e2e.test.js` → `#89 MCP e2e AC1/AC3.a/AC3.d: an ambiguous MCP find_patient returns redacted candidates and records every candidate id as disclosed`. MCP suites 92/92; `npm test` 1552 tests, 1516 pass, 0 fail, 36 skipped (green.log). This was not rerun with PostgreSQL: the MCP server reads through the same `findPatientForModel`, which the integration test covers on both adapters.
2. **Name-only upload rows** create a new patient even when patients of that name exist (C2, unchanged since #88). It is not this bug, but a product owner may want a duplicate-name warning on the preview.
3. **Whitespace in stored names.** `patientMatches` compares names case-insensitively but does not trim, so a stored "Max " and a lookup for "Max" do not match. Upload rows are trimmed, so this only affects records saved with stray spaces through other paths.
