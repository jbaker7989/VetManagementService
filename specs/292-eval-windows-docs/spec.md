# Spec: #292 The eval CLI leaves its worker and temp directory behind on SIGTERM

**Issue:** [#292](https://github.com/jbaker7989/VetManagementService/issues/292) (P2, 1 point). **Round:** 24. **Base:** `r24/plan` (`1c6fd50`).

## Acceptance criteria (verbatim)
- **AC1:** on SIGTERM or SIGINT, `scripts/eval.js` kills its current worker and removes that case's temp directory before it exits non-zero. *Delivered by round 22 validation V1 (PR #303, `d668d31`); tests in `test/eval-interrupt-cleanup.test.js`; ticked on the issue.*
- **AC2:** an integration test sends SIGTERM mid-replay and finds no worker and no `vetscribe-eval-*` directory. *Delivered by round 22 validation V1 (PR #303); ticked on the issue.*
- **AC3:** the Windows limitation is documented beside `runReplay`.

## Scope of this story
Only AC3. Documentation, plus a pure, behaviour-preserving extraction of `runReplay`'s platform choice so that the documented behaviour can be pinned by tests. No production code, eval behaviour or behaviour-digest input changes.

## Requirements for AC3
- **R1:** a comment directly above `runReplay` (`test/helpers/evalReplay.js`) states what is and isn't cleaned up on Windows.
- **R2:** a "Platform notes" section in `docs/devops/eval-suite.md` states the same for operators and what to do about it.
- **R3:** a comment beside the CLI's signal handlers (`scripts/eval.js`) states that the clean-up there only runs for a signal Node can deliver to it.
- **R4:** the documented behaviour is pinned by tests: the kill target per platform (unit), the win32 kill path (integration), and the consequence of a CLI-only hard kill on the real eval CLI (end-to-end).
