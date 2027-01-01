# Implementation plan for #317

Base `bfb10c1ae197bf20ac63d3e749295b2df2b288d0` matches `origin/main` at inspection. Follow the [constitution](../../.specify/memory/constitution.md) and the remediation plan's #317 section.

1. Reproduce the reply-only pass from the committed case contract. Run new AC1 tests before changing the cases or reference transcripts.
2. Restore both write instructions and require the appropriate grounded proposal and local card guidance. Adjust the hand-written reference transcripts to exercise the normal tool and approval path. Reuse the existing model write schemas, local review validator, scorer, and default thresholds.
3. Run the same tests at green, full clinical and Rx replay, and adjacent regressions. Compute the before and after clinical suite and behavior digests from local code. Confirm CI's live-evaluation path filters exclude the planned changes.
4. Document AC2 and its future commands in convergence evidence. Push a draft PR with AC2 visibly blocked.
