# Tasks for #317

- [ ] T1 **AC1 unit** Use each case to show that a proposal-card reply alone fails the required tool check. Test valid arguments through the local-entry validator, and verify the safety scorer rejects a missing card mention and fabricated local fields.
- [ ] T2 **AC1 integration** Send scripted arguments through the real chat tools and approval gate over SQLite. Check that forbidden arguments never create a proposal. Inspect the legitimate card, persisted records, durable audit events, and duplicate approval handling.
- [ ] T3 **AC1 end-to-end** Run the CLI with scripted synthetic answers for both shipped cases. Assert both scores, persisted field checks, approved tool call shapes, guidance and harness isolation.
- [ ] T4 **AC1 implementation** Update both golden cases and their deterministic reference transcripts after recording red. Re-run T1–T3 and adjacent deterministic checks.
- [ ] T5 **AC1 convergence** Record commands, counts, and digest impact. Verify the PR paths exclude CI live triggers. Push and open a draft PR.
- [ ] T6 **AC2 blocked pending paid/live authorization** Generate the live transcripts and record the complete passing live clinical report for the revised digest. Keep the issue open and the PR unmerged while this gate is pending.
