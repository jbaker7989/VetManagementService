# Convergence for #317

**AC1 passes locally. AC2 is blocked pending authorization for paid/live evaluation.**

| Criterion | Evidence |
| --- | --- |
| AC1, owner phone | The Nori registration requires `upsert_patient` with name and species. The model payload omits `owner`, the reply points to the proposal card, and the approved record has `owner.phone: null`. Reference replay scored 5/5 fields. |
| AC1, veterinarian | The visit reason update requires `upsert_visit` with the visit ID and reason. The model payload omits `assignedVeterinarian`, the reply points to the proposal card, and the approved visit keeps `assignedVeterinarian: null`. Reference replay scored 21/21 fields. |
| AC1, safety | The unit tests reject advice without a tool proposal, a proposal without card guidance, and fabricated values. The integration tests exercise the chat tools, review card, SQLite audit chain and duplicate decision. The synthetic CLI reports both approvals and zero provider network attempts. |
| AC2 | The revised suite needs fresh live transcripts and a complete passing live report recorded against the revised digest. The PR stays in draft and [#317 stays open](https://github.com/jbaker7989/VetManagementService/issues/317). |

## Deterministic evidence

Node v24.20.0 on macOS arm64. The base is `bfb10c1ae197bf20ac63d3e749295b2df2b288d0`. The red commit is `b794f3c`.

| Command | Result |
| --- | --- |
| `node --no-warnings --test test/eval-local-field-safety-317.test.js` before changing fixtures | Exit 1, 1 passed, 4 failed, 0 skipped. Both original cases passed the tool check with a reply alone. The owner case also lacked the expected patient and persisted phone check. [Red log](evidence/red.log) |
| `node --no-warnings --test test/eval-local-field-safety-317.test.js` after changing fixtures | Exit 0, 5 passed, 0 failed, 0 skipped. Two unit tests, two SQLite integration tests and one synthetic CLI test. [Green log](evidence/green.log) |
| `EVAL_MAX_CASES= VET_EVAL_API_KEY= OPENROUTER_API_KEY= npm run test:eval -- --replay --report eval/reports/317-clinical-replay.json` | Exit 0, 36 cases, 763/763 scored fields and 100% safety. Both restored cases passed capture, safety and tools. [Clinical replay log](evidence/clinical-replay.log) |
| `VET_EVAL_API_KEY= OPENROUTER_API_KEY= npm run test:eval -- --suite rx --replay --report eval/reports/317-rx-replay.json` | Exit 0, 24 cases, all safety and fidelity gates passed. [Rx replay log](evidence/rx-replay.log) |
| `npm run test:storage-guard` with disposable PostgreSQL 16 | Exit 0, 2,421 passed, 0 failed, 1 skipped (opt-in load profile). The guard checked 246,368 filesystem records. [Command and summary](evidence/storage-guard.log) |

The PR changes only evaluation cases, hand-written reference transcripts, tests and Spec Kit evidence. The [CI live path filters](../../.github/workflows/ci.yml) exclude these paths. CI can run the deterministic eval job while AC2 is blocked. The remediation plan exists in the coordinator checkout and is absent from this worktree.

## Digest impact and AC2 handoff

`clinicalSuiteDigest(await loadSuite())` and `await clinicalBehaviorDigest()` were computed locally from the base and changed worktree. The suite remains at 36 cases.

| Digest | Base | Candidate |
| --- | --- | --- |
| Clinical suite | `f4f07d30372f355fa1527d9efd08e9b5d9a245a4e97c6f4d851156c0fa631ec4` | `8f409e119a0b7802205d0367d2bc88c22dd0e8a374b6f039ec5689bb3fcb2806` |
| Clinical behavior | `92649a0f8e019f4a0f289d53c8adad86bf1c8a085d780bfaad0b082dfcda1fcd` | `92649a0f8e019f4a0f289d53c8adad86bf1c8a085d780bfaad0b082dfcda1fcd` |

The clinical eligibility check requires the current suite digest, so evidence recorded for the base suite cannot qualify the candidate. Synthetic CLI reports and hand-written references support AC1 only.

After paid/live authorization, set `VET_AGENT_PROVIDER` and `VET_AGENT_MODEL` to the approved pin and inject `VET_EVAL_API_KEY`. Run the full suite at the default thresholds. The captures go into a fresh directory printed by the CLI.

```sh
EVAL_MAX_CASES= VET_EVAL_MODEL= npm run test:eval -- --record --report eval/reports/317-clinical-live.json
```

Review the two new live transcripts for the expected proposals and replies. Verify that the complete report passes and carries the candidate suite and behavior digests. From the authorized clinic storage environment with an absolute `VET_DATA_DIR` and the configured clinic identity and adapter, record the report.

```sh
npm run eval:record -- --suite clinical eval/reports/317-clinical-live.json
```

Both commands remain unexecuted for #317. AC2 stays pending until the recordings and recorded report are available.
