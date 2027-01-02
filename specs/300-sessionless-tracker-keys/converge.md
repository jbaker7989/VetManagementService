# Verification for #300

| AC | Unit | Integration | End-to-end |
| --- | --- | --- | --- |
| AC1 | Same pair alerts. Different sources, different IDs, partial identities, anonymous calls and session keys stay separate. Reads and mutations each use the rule. | 10 reads from one source and 11 from the other raise zero alerts. The first caller's 21st read raises exactly one. | The same sequence reaches the live server audit through a fixture. The gauge shows two separate windows, then three with a session-bound call. |
| AC2 | Odd and long IDs use bounded, private keys. Logs project only reviewed fields, and metric label values come from the existing closed sets. | The real renderer receives aggregate stats. Its output contains neither caller ID nor the synthetic session ID. | An authenticated HTTP scrape exposes an unlabeled key gauge and fixed eviction reason labels. Neither caller ID nor the session ID appears. |
| AC3 | Three new tests | One new test | One new test |

The plan-base sequence pooled 21 reads into one window and produced a false alert. All five tests failed on the #299 head before implementation. The combined targeted green run passed 119 of 120 tests. The existing PostgreSQL metrics case skipped because `VET_PG_TEST_URL` was unset. The dependency audit passed, and none of the 39 declared clinical and Rx behaviour inputs changed.

The E2E preload only binds the test child and uses its existing private IPC channel. Production changed only in `lib/audit.js`. The sessionless defect is latent on current routes, as recorded in `clarify.md`.

See `evidence/reproduction.log`, `evidence/red.log`, `evidence/green.log` and `evidence/gates.log`. The #299 verification and outstanding low-severity wall-clock rollback finding are documented in [the #299 converge report](../299-tracker-cap-per-kind/converge.md).

Proposed follow-up: Emit a tool diagnostic for accepted integration proposals.
