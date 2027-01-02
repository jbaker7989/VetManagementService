# #167 integration with #163

The three draft suites are registered in `lib/eval/specialists/index.js`. CI runs them alongside triage. The runner preserves per-case fabrication counts and checks the current scorer policy when recording evidence.

`test/ma-36-draft-suites-e2e.test.js` exercises the evaluation and record commands, refuses fabricating reports, and verifies that each specialist requires its own passing evidence.
