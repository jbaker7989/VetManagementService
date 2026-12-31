# #257 Implementation plan

**Base** `ea6a8b47b040fc4ed9f3f0a5d467e31d0773a0b2` on `jbaker7989/round1-bug-integration`

**Parent and historical evidence** [MA-15 plan](../057-durable-triggers/plan.md), [MA-15 converge](../057-durable-triggers/converge.md), [#256 recovery](../256-proposal-recovery/spec.md), and the bundled fix at `da5398a6cf02304ccb3ca9cfbe967d74f09b6db3`.

- **AC1.** Exercise the durable claim and recovery path in `lib/agents/jobs.js` and the existing `lib/store.js` run admission transaction. Reuse `owedAudit`, `abandonedAttempt`, and the audit request ID. Preserve compatibility with jobs already persisted. Verify conflict evidence through the authoritative audit read.
- **AC2.** Keep retries on the existing delay, audit before adoption or switch decisions, and fence state writes. Keep the third-attempt terminal path independent of clinic switches and freshness checks after proposal adoption. Re-run owns scheduling separately under #258. Share the boundary that a running job has priority over creating a replacement for a stale visit and agent job.
- **AC3.** Add issue-tagged cases to the three existing MA-15 suites. The integration fixture uses two real store connections, scoped append faults, a suspended write to force overlap, and explicit lease expiry. The E2E fixture uses authenticated visit changes and the real background worker with a scripted model.

Keep a tests-only red commit. Run on the pinned candidate and a targeted historical regression in the isolated checkout when a case already passes the candidate. Record Node and PostgreSQL versions, exact commands, results, and the Spec Kit converge checks. No provider calls.
