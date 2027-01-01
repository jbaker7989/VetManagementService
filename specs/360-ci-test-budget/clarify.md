# Clarifications

- The GitHub job log places the cancellation during the compatibility step. The storage guard finished and reported its filesystem check before compatibility started. The compatibility test process printed its passing summary, but GitHub cancelled the step before it finished.
- Zero required skips means all tests required by this job must execute. The existing #251 synthetic load profile is opt-in through `VET_EVAL_LOAD_LOOPS` and outside the normal job.
- A rerun of the original #357 head still uses the 15-minute cap. Confirm the fix with a new #357 head after the separate #360 PR is merged.
