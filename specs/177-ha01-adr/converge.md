# Converge: #177 HA-01 consistency and availability ADR

Base `origin/main` 650b194. Node v24.20.0, PostgreSQL 16 (`postgres:16`, throwaway). All tests are in
`test/docs-ha-adr.test.js`.

| AC | Result | Test(s) |
|---|---|---|
| AC1 ADR and CAP choice | Met. Status (Accepted, product owner, 2026-12-25), Context, Decision, Consequences, Alternatives considered; the consistency paragraph reuses the gap analysis wording. | unit "the ADR exists with status…", unit "the CAP decision is consistency first…" |
| AC2 Per-dependency behaviour | Met. One five-column table, exactly six complete rows (PostgreSQL, OIDC, model provider, archive storage, mail/delivery, FDA source) with the plan's required content. | unit "the per-dependency table has one complete row for each dependency" |
| AC3 Targets | Met, as decided by the product owner on 2026-12-25 (plan 8c4abe6): scope (whole service incl. AI, 24×7, monthly, successful requests plus a 30 s probe, region loss excluded); 99.99% (4 min 23 s a month, 52.6 min a year), maintenance not excluded; MTTR/MTTD/MTTA/MTBF; RPO/RTO table for the clinic database (RTO ≤ 2 min, asynchronous standby in another zone, RPO ≤ 5 min with bounded lag, 35-day PITR, quarterly drill), app servers (3 replicas, 3 zones, RTO 0), region disaster (RTO ≤ 1 h, RPO ≤ 5 min) and archive (24 h / 4 h); AI at 99.99%; latency, deploys, capacity; error budget policy. | unit "targets are decided by the product owner…", unit "MTTR, MTTD, MTTA and MTBF", unit "RPO/RTO for the database, app servers, region disaster and archive", unit "AI features at 99.99%, latency, deploys, capacity…" |
| AC3a Gap and proposed story | Met. "Today's deployment" says one replica does not meet the targets and names HA-02 to HA-08, OBS-01 to OBS-04, #145 and the AI-failover gap. "Story HA-10: AI model provider failover with live-eval gating" says it is filed as HA-10 ([#214](https://github.com/jbaker7989/VetManagementService/issues/214)) under #170, with a user story and six acceptance criteria. The "Model provider down" row fails over to a second provider or region first. | unit "the gap statement names the closing stories and the filed AI-failover story HA-10 (#214)…"; unit "the per-dependency table…" (model row) |
| AC4 Story mapping | Met. HA-02 to HA-10, each with its issue link (#178–#185, #214) and property. | unit "the story mapping…"; e2e (numbers agree with the gap analysis) |
| AC5 Runbook | Met. "Single replica" replaced by "Replicas and availability": ADR link, HA-02 to HA-07 links, one-replica rule until HA-02 to HA-05, SQLite same-volume warning kept. | integration "the runbook replaces the Single replica constraint…" |
| AC6 Gap analysis | Met. HA-01 row: "done, see ADR HA-01" (link resolves). Hygiene list: #138, #142, #131 closed; #57–#63, #68, #69 remain open with what is left in their comments (checked with `gh issue view`, read-only, on 2026-12-25). | integration "the gap analysis marks HA-01 done…" |
| AC7 Links resolve | Met. Every relative link and heading anchor in the ADR resolves, starting from the runbook's link. | e2e "from the runbook, the ADR is reachable…"; unit helpers (`linkProblem`, `slug`) |

Three levels (constitution III): 10 unit, 2 integration, 1 end-to-end test (13 in all).

## Decisions and deviations
- **Target change mid-round.** Tests were written against the plan's first targets (99.9%), then updated to the
  product owner's 99.99% decision (coordinator message, plan commit e1f23dd) before any implementation; `red.log` is
  from the updated test. 99.9% is recorded under Alternatives considered.
- **Target contract, not current behaviour.** The dependency table is the contract HA-08 (#184) implements and
  fault-tests. The ADR says where today differs (the current 503 body is "Clinic storage unavailable").
- **Browser and Docker suites not run:** no UI, image or compose change in this item, and the plan names them only for
  UI changes and #190.
- No code, route, env var, storage operation or `agent-home` change; no files outside the item's list.

- **Round 2 (plan 8c4abe6).** The product owner answered the open target questions. The test was extended first
  (`evidence/red-2.log`: 7 pass, 6 fail on the new targets, the model-provider row and the missing proposed story), then
  the ADR was updated. The asynchronous standby means a failover can lose the last seconds of committed writes inside the
  5-minute RPO; the ADR lists that under Consequences. The coordinator filed the AI-failover story as #214 on 2026-12-26.
- **Round 3 (#214 filed).** Test first (`evidence/red-3.log`: 13 tests, 11 pass, 2 fail: the gap does not name
  HA-10 (#214), and no HA-10 mapping row), then the ADR edit. HA-10 is checked in the story mapping but not against the
  gap analysis, which predates it.

## Test results
RED (`evidence/red.log`): 9 tests, 1 pass (the helper unit test), 8 fail: the ADR file does not exist (ENOENT), the
runbook still has "Single replica" and no ADR link, and the gap analysis HA-01 row is not marked done.

RED round 2 (`evidence/red-2.log`): 13 tests, 7 pass, 6 fail (model-provider failover wording, "decided by the product
owner", MTTx, the 2-minute database RTO, AI at 99.99%, OBS-01 to OBS-04 in the gap and the proposed story).

GREEN (`evidence/green.log`, round 2):
| Command | Result |
|---|---|
| `node --test test/docs-ha-adr.test.js` | 13/13 pass |
| `npm test` with `VET_PG_TEST_URL` (PostgreSQL 16, `--test-concurrency=2`) | 1347/1347 pass, 0 skipped |
| `npm run test:eval -- --replay` | PASS: capture 100%, safety 100%, 36 cases |
| `npm run test:eval -- --suite rx --replay` | PASS: Rx 24/24 cases |
