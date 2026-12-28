# #297 Eval case workers pay the full agent SDK start-up for every replay case

**Issue:** [#297](https://github.com/jbaker7989/VetManagementService/issues/297) (P2, bug). **Round:** 25. **Base:** `r25/plan` (38a166c).
**Branch:** `r25/297-eval-worker-boot`. **Builds on:** #251 (pre-warmed, single-use case workers) and #265 (stage timings).

## Story

As a developer, I want each eval replay case worker to start quickly, so the golden replay holds its budget on a
CPU-limited runner instead of only hiding the start-up behind pre-warmed spares.

## Acceptance criteria (verbatim)

- **AC1:** the median `workerBootMs` falls by at least half, without changing `clinicalBehaviorDigest()` or the one-process-per-case isolation, unless the change ships with a new live clinical report.
- **AC2:** case 29 passes at 16 loops per core under a CPU quota (`docker --cpus=4`).
- **AC3:** unit, integration and e2e coverage.

## Requirements derived from the round 25 plan

- **R1.** Prove the mechanism first (where `workerBootMs` goes) and record each option's measurements (`clarify.md`).
- **R2.** No behaviour-digest input changes (`lib/tools.js`, prompts, skills, `agent-home/settings.json`, `lib/rxAgent.js`, `lib/rx/` and the rest of `clinicalBehaviorFiles()`); no worker reuse.
- **R3.** A generated artifact lives only in the system temp directory (or a gitignored folder), is built from the same sources, and is removed with the run, including an interrupted run.
- **R4.** A corrupt or stale artifact is rebuilt or falls back to the normal path; old code never runs silently.
- **R5.** The scored replay output is identical with and without the artifact (report hash).
- **R6.** A new dev dependency is justified and passes the audit gate.
- **R7.** Re-measure memory per worker after the change (input to #298).

## Out of scope

- Changing `DEFAULT_PREWARM` or `prewarmDepth()` (#298 owns them).
- Live and synthetic runs: they keep starting workers from source.
