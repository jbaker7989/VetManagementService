# Analysis

PR #357’s storage guard reported 2,447 passes, zero failures, and one existing opt-in skip. Compatibility printed 81 passes with zero skips before cancellation. The runner cancelled the overall job while the compatibility step was still active.

The GitHub job limit is the outer bound. An earlier command deadline allows `timeout --verbose` to name the subprocess and signal in the log before GitHub can terminate the job. An ordinary command exit passes through. A deadline reached under TERM produces exit 124. A command that persists beyond the 15-second grace period is killed and the timeout logs the escalation. The test step fails on every nonzero exit.

The focused command end-to-end test exercises actual shell and timeout behavior without waiting for production-length deadlines. The PostgreSQL sequence exercises the actual payloads. Hosted verification on a refreshed #357 head is required to confirm the combined schedule on GitHub’s runner.
