# Implementation plan

1. Add failing unit, HTTP/SQLite integration and authenticated end-to-end tests.
2. Add injectable Rx agent, trusted routing, recorded hourly limiter, durable intent/denial events, workflow completion and safe status mapping.
3. Remove consultation capability from all clinic tool/session construction, retaining historical audit vocabulary.
4. Update brain, add reference safety case and recording, require literal Ask Rx mention in the deterministic scorer.
5. Update API/switch/hand-off/env documentation, run full Node suite and replay gate, converge and commit.

Ownership exceptions: constitution-required Spec Kit artifacts; .env.example and README env/architecture text explicitly required by the task or necessary to remove obsolete routing descriptions; minimal optional mustMention support in lib/eval/format.js and scorer.js; reviewed eval baseline refreshed after adding a case so the existing baseline-comparison test remains meaningful. No Rx implementation or dose files are edited.
