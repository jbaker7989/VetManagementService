# Tasks

- [x] Read constitution, complete plan and issue #35; clarify/checklist/analyze in plan.md.
- [x] Add failing tests and record output before implementation.
- [x] Implement shared validation, schema, store guard and escaped bill rendering.
- [x] Run required suites, record results, converge and commit; coordinator authorized browser environment exception (msg_663fc3a79296).

Acceptance mapping: discount unit matrix -> AC1/2/3; store integration and legacy fixture -> AC2/3/5; tool through HTTP approval e2e -> AC2/3; Chromium discount preview -> AC4.

Failing-first evidence (before implementation):
- `node --test test/discounts.test.js`: 0 passed, 3 failed. Unit received null instead of a negative-charge error; store lacked the expected rejection; tool allowed the invalid charge to reach the approval timeout. Full output: evidence/red.log.
- Chrome `--test-name-pattern='Chromium highlights discounts'`: 0 passed, 1 failed because the discount highlight, reason and summary were absent. Output: evidence/red-browser.log.
- Focused green after implementation: billing, preview and discounts tests 40 passed, 0 failed (evidence/focused.log).
- Added an actual MCP transport regression validating invalid input rejection and valid reason persistence.

Final gates completed: npm test: 960 passed, 0 failed, 1 existing TODO (961 reported); clinical replay: 36 cases, 100% capture and safety; Rx replay: 24/24; archive: 16/16. No prompt replay recapture was needed. Initial browser: 21 passed / 9 failed; retry stopped per coordinator: 19 passed / 9 failed / 1 cancelled. Discount browser test passed both runs. Coordinator will validate the full browser gate.
