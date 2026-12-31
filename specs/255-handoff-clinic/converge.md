# Convergence for #255

[Issue #255](https://github.com/jbaker7989/VetManagementService/issues/255) · [Spec](spec.md) · [Plan](plan.md) · [Tasks](tasks.md) · [Authoritative round plan](../../docs/plans/bug-rounds-next-six.md#255--require-verifiable-clinic-identity-on-a-clinic-bound-handoff)

All acceptance criteria pass on `14010765d79daa80c4b4ce9adf2c245b1b524cbd`. The base was `ea6a8b47b040fc4ed9f3f0a5d467e31d0773a0b2` on `jbaker7989/round1-bug-integration`. The tests-only checkpoint is `934913eb31871b903ec9b769439f2156b850d53b`. The evidence commit contains documentation only.

The base already enforced strict matching with an explicitly configured clinic. The confirmed gap was that the gate could treat a bound datastore as unbound when engine configuration was omitted. The missing-clinic path ran a model, and the mismatched-clinic path attempted a message write which the store rejected before a refusal was recorded. The fix reads the datastore's durable binding for both authorization and refusal attribution, falling back to explicit engine configuration for unbound stores. The original actor snapshot still governs every hop.

| AC | Evidence |
| --- | --- |
| AC1 | The new unit cases check the `clinic_mismatch` decision with an explicit bound clinic. Both datastore integrations check omitted, null, foreign, and stale configuration paths, including mutation of the source actor after root creation. Denials persist one north-clinic refusal with the local executor, run ID, and closed-vocabulary metadata, and zero model calls or hop rows. Empty and malformed IDs fail root validation before an envelope or audit principal is accepted. |
| AC2 | Separate same-clinic staff and service cases run once and retain the original frozen identity in messages and linked audit events after mutation of the source actor. The unit controls cover a service without the service role, a staff-only agent, a service without a clinic, and anonymous local operation. |
| AC3 | The three new E2E cases use real OIDC, HTTP approval of a visit close, SQLite, and `startAgentWorker`. Missing identity yields an audited handoff refusal and no draft. Foreign identity fails at workflow admission and leaves the failed attempt's audit owed, with zero hops or drafts. Matching identity invokes the summary model stand-in once, persists the conversation, and exposes one draft in the HTTP review queue. |

## Validation

Node `v24.20.0`, npm `12.1.0`, Specify `1.0.13`, and disposable PostgreSQL `16.15` with TLS enabled. SQLite used Node's bundled driver. Test trees were created using `git archive` with the worktree's `node_modules` linked into each tree. These trees had no production `.env`. Test commands ran through `env -i` with only `PATH`, `TMPDIR`, a disposable `HOME`, and `VET_PG_TEST_URL` and `VET_PG_TEST_CONTAINER` for the isolated `vet-bug-255-pg` container on loopback port `54534`. All runners used scripted or local fixture providers. The archive shell initially selected Node `v26.15.1`. The full story red and green runs and the handoff regression run were repeated with the Node 24 binary first on `PATH`, with identical counts. The separate adjacent run on Node 26 was stopped when the coordinator limited work to scoped #255 verification.

| Run | Tree | Exit | Pass | Fail | Skip |
| --- | --- | ---: | ---: | ---: | ---: |
| Pinned candidate red | `934913e` | 1 | 21 | 9 | 0 |
| Historical guard replay | `934913e` with the `619361f` truthiness guard restored | 1 | 15 | 15 | 0 |
| Story green | `1401076` | 0 | 30 | 0 | 0 |
| Handoff and migration regressions | `1401076` | 0 | 58 | 0 | 0 |

Node counts the integration parent tests in these totals. The story green run includes seven unit cases, nine integration scenarios and one parent on each datastore, and three E2E cases. See [red](evidence/red.log), [green](evidence/green.log), and [regression evidence](evidence/refactor.log).

The story selection ran against all three validation trees. The regression and the stopped adjacent run both used `1401076`.

```sh
gh issue view 255 --repo jbaker7989/VetManagementService --json state,updatedAt,assignees,body,url
node --test --test-name-pattern='^255 (unit|integration|e2e)' test/agent-handoff-unit.test.js test/agent-handoff-integration.test.js test/agent-handoff-e2e.test.js
node --test test/agent-handoff-unit.test.js test/agent-handoff-integration.test.js test/agent-handoff-e2e.test.js test/pg-migration-order.test.js
node --test --test-concurrency=1 test/multi-agent-rx.test.js test/ma15-durable-triggers.test.js test/ma15-recovery.test.js test/ma15-durable-triggers-e2e.test.js test/ma-autonomy-e2e.test.js test/ma16-switches-e2e.test.js test/ma16-ma15-integration.test.js
git diff --check ea6a8b47b040fc4ed9f3f0a5d467e31d0773a0b2 HEAD
```

For the historical replay, the sole source edit was to replace `clinicMatches` with `(initiator, clinicId) => !clinicId || !initiator.clinicId || initiator.clinicId === clinicId` in the checkpoint archive. Both the historical and candidate failures reached the expected code boundary and used the same tests and real-store setup.

## Spec Kit

Applied the installed `speckit.clarify`, `speckit.checklist`, `speckit.analyze`, and `speckit.converge` prompts directly. Clarify resolved which clinic source governs and separated invalid root identity, handoff denial, and run-admission audit debt. Checklist and analyze found the three ACs covered across the requirements and task list, with separate staff and service controls and no constitution conflicts. The checklist prerequisite initially could not find a project template. Using the bundled `checklist-template.md` in the disposable archive resolved it. Converge traced the final results to every AC and required no follow-up implementation. No refactor was needed.

The installed `check-prerequisites.sh` was run with `SPECIFY_FEATURE_DIRECTORY=specs/255-handoff-clinic` and `SPECIFY_FEATURE_NO_PERSIST=1`. The modes were `--json --paths-only` for clarify, `--json --template checklist-template` for checklist, and `--json --require-spec --require-tasks --include-tasks` for analyze and converge.

The coordinator reported that the shared Round 1 candidate is blocked from publication. The #255 result stays local. The combined Round 2 candidate, independent review, full round matrix, and publication remain coordinator gates.
