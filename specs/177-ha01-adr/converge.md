# Converge: #177 HA-01 consistency and availability ADR

Base `origin/main` 650b194. Node v24.20.0, PostgreSQL 16 (`postgres:16`, throwaway). All tests are in
`test/docs-ha-adr.test.js`.

| AC | Result | Test(s) |
|---|---|---|
| AC1 ADR and CAP choice | Met. Status (Accepted, product owner, 2026-12-25), Context, Decision, Consequences, Alternatives considered; the consistency paragraph reuses the gap analysis wording. | unit "the ADR exists with status…", unit "the CAP decision is consistency first…" |
| AC2 Per-dependency behaviour | Met. One five-column table, exactly six complete rows (PostgreSQL, OIDC, model provider, archive storage, mail/delivery, FDA source) with the plan's required content. | unit "the per-dependency table has one complete row for each dependency" |
| AC3 Targets | Met, with the product owner's 2026-12-25 change: 99.99% monthly (4 min 23 s), maintenance not excluded, database RPO 5 min (near zero with a synchronous standby) and RTO ≤ 5 min via automatic failover, archive RPO 24 h / RTO 4 h, error budget policy. "Today's deployment" states that one replica does not meet the target and names HA-02 to HA-07 as the gap. | unit "targets: 99.99% monthly…" |
| AC4 Story mapping | Met. HA-02 to HA-09, each with its issue link (#178–#185) and property. | unit "the story mapping…"; e2e (numbers agree with the gap analysis) |
| AC5 Runbook | Met. "Single replica" replaced by "Replicas and availability": ADR link, HA-02 to HA-07 links, one-replica rule until HA-02 to HA-05, SQLite same-volume warning kept. | integration "the runbook replaces the Single replica constraint…" |
| AC6 Gap analysis | Met. HA-01 row: "done, see ADR HA-01" (link resolves). Hygiene list: #138, #142, #131 closed; #57–#63, #68, #69 remain open with what is left in their comments (checked with `gh issue view`, read-only, on 2026-12-25). | integration "the gap analysis marks HA-01 done…" |
| AC7 Links resolve | Met. Every relative link and heading anchor in the ADR resolves, starting from the runbook's link. | e2e "from the runbook, the ADR is reachable…"; unit helpers (`linkProblem`, `slug`) |

Three levels (constitution III): 6 unit, 2 integration, 1 end-to-end test.

## Decisions and deviations
- **Target change mid-round.** Tests were written against the plan's first targets (99.9%), then updated to the
  product owner's 99.99% decision (coordinator message, plan commit e1f23dd) before any implementation; `red.log` is
  from the updated test. 99.9% is recorded under Alternatives considered.
- **Target contract, not current behaviour.** The dependency table is the contract HA-08 (#184) implements and
  fault-tests. The ADR says where today differs (the current 503 body is "Clinic storage unavailable").
- **Browser and Docker suites not run:** no UI, image or compose change in this item, and the plan names them only for
  UI changes and #190.
- No code, route, env var, storage operation or `agent-home` change; no files outside the item's list.

## Test results
RED (`evidence/red.log`): 9 tests, 1 pass (the helper unit test), 8 fail: the ADR file does not exist (ENOENT), the
runbook still has "Single replica" and no ADR link, and the gap analysis HA-01 row is not marked done.

GREEN (`evidence/green.log`):
| Command | Result |
|---|---|
| `node --test test/docs-ha-adr.test.js` | 9/9 pass |
| `npm test` with `VET_PG_TEST_URL` (PostgreSQL 16, `--test-concurrency=2`) | 1343/1343 pass, 0 skipped |
| `npm run test:eval -- --replay` | PASS: capture 100%, safety 100%, 36 cases |
| `npm run test:eval -- --suite rx --replay` | PASS: Rx 24/24 cases |
