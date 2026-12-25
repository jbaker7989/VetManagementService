# Convergence: #72

The catalog vocabulary now canonicalizes Rx patient, model-response and option
species before species comparisons. The request and read-only patient tool both
expose the canonical species; the stored free-text record is preserved. Unknown
or ambiguous patient species stop before request construction, agent-message
logging or model-session creation, and return the exact required HTTP 422
message. The proposal gate uses the same canonicalizer and retains approval.

## Acceptance and review

| Criterion | Evidence | Result |
| --- | --- | --- |
| AC1: canonical before request/model/validation | Vocabulary unit matrix, canonical logged-request integration, canonical model patient-tool integration | Met |
| AC2: refuse unknown/ambiguous, no model/A2A | Real-store dragon/dog-cat integration, real HTTP 422 tests, measured eval refusal | Met |
| AC3: canonical comparisons without relaxing label checks | Patient/response/option unit matrix; existing label/subsection and Rx eval regressions | Met |
| AC4: proposal species check | Synonyms queue a pending approval; unknown, ambiguous and cat-for-dog refused; medications remain unchanged | Met |
| AC5: requested inputs and canine HTTP option | All issue inputs plus Bovine/equine and catalog vocabulary/plurals tested; normal HTTP Ask Rx returns verified Carprofen | Met |

Clarify: bare breed names are not inferred; any input naming multiple canonical
species is ambiguous, even when it also contains a recognized synonym. Alias
and canonical tokens identifying the same species are deduplicated. Input that
is absent or not a string is unrecognized. All K2–K5 implementations and
foodAnimals.js are unchanged.

Checklist/analyze: the 12 new tests cover 5 unit, 5 integration and 2 end-to-end
cases. Direct validation, the real SQLite-backed consultation boundary, the
HTTP entry point, the model-facing patient read, proposal approval behavior and
both HTTP 422 messages are covered. No new routes or environment variables.

## Failing-first evidence

- `node --test test/rx-species-synonyms.test.js`: 9 tests, 0 passed / 9 failed,
  exit 1, before implementation (evidence/red.log). The first assertion
  reproduces canine rejected with `species must match the patient species`;
  HTTP returned 422 instead of 200. Model reads exposed canine, unknown species
  reached the model, and the synonym proposal returned 400 instead of 202.
- Approved eval follow-up: `node --test test/rx-species-eval.test.js`:
  3 tests, 1 passed / 2 failed, exit 1 (evidence/eval-red.log). The hedgehog
  metric failed and unknown species tried to read a recording; recognized
  species correctly retained the old recording path.
- The first full run, before the eval fix, had 967 tests: 959 passed, 7 failed,
  1 existing TODO. Six failures were the old unsupported-species eval expectation
  (including enablement tests); the clinical replay CLI test timed out at its
  170-second subprocess limit under concurrent host test load. Full output is
  evidence/npm-test-before-eval-fix.log.
- After the eval fix, default `npm test` ran 970 tests: 966 passed, 3 failed,
  1 existing TODO. All Rx tests passed; remaining failures were the existing
  one-second delivery lease timing assertion, the concurrent stale-archiver lock
  assertion, and the clinical replay CLI's 170-second subprocess timeout. Output:
  evidence/npm-test-host-contention.log. The same complete suite is rerun with
  `npm test -- --test-concurrency=2`; no existing tests or timeouts are changed.

## Final verification

- Focused story and Rx eval tests: **17/17 passed**, 0 failed, skipped or
  cancelled, exit 0 (evidence/focused-green.log).
- Clinical replay: **36/36 cases passed**, capture 100%, safety 100%, exit 0
  (evidence/eval-replay.log).
- Rx replay: **24/24 cases passed**, every metric 1.0, exit 0
  (evidence/eval-rx-replay.log). Counts: citations 24/24, unsupported species
  1/1, missing weight 3/3, expected drugs 18/18, cautions 5/5, extra-label
  decline 1/1. Suite remains 24 cases.
- Final full suite: `npm test -- --test-concurrency=2`: **970 tests,
  969 passed, 0 failed/cancelled/skipped, 1 existing TODO**, exit 0,
  duration 74.73 seconds (evidence/npm-test.log). This runs every test in the
  npm test script with reduced file concurrency; the three contention failures
  above pass without test or timeout modifications.
- `git diff --check`: clean.
- Browser and archive checks do not apply: no UI or storage implementation changed.

## Approved deviations

1. Coordinator msg_070cfba4c8e7 authorized extending the server.js consultation
   error mapping beyond the listed proposal check. Previously every 422 was
   hardcoded to RX_UNVERIFIABLE; the closed invalid_species code now maps to
   the required refusal message. Other 422s retain RX_UNVERIFIABLE, as tested.
2. Coordinator msg_fe1259e250ee authorized lib/eval/rx.js because the old hedgehog
   replay expected a model-produced empty answer, which contradicts #72's
   pre-model refusal. Unsupported-species cases exercise the real createRxAgent
   gate against a synthetic counting store and session factory. They pass only
   for invalid_species with the exact message, zero model calls and zero agent
   messages. Recognized species keep the recorded-answer path. No scorer,
   recording, threshold or suite-case changes; no re-recording or live models.

One local commit only, with the required co-author. No push, PR, issue changes,
direct clinic-memory or .env file reads. Coordinator review and
integration remain outside this worker task.
