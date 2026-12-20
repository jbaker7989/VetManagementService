# Implementation plan

Use the existing drugCatalog full-section get API and Zod dependency. Separate envelope failures
(retry) from per-option failures (drop/count). Preserve quote words, punctuation, case and order;
normalise whitespace only for matching. Canonical catalog metadata replaces accepted model metadata.
Use the stored patient species, never the question or proposed species as the authority.

Keep one fresh session per consultation and reuse it for one correction prompt. Persist every
request before prompting and every response/validation before disclosure. Append a linked
rx.validation audit event with existing count/reason vocabulary. Any logging failure withholds output.
Render only the accepted object. Update brain.md and only the owned consultation documentation section.

Tests first: unit extraction/option matrix, real-store retry/log integration, and consultation-tool
end-to-end injection rejection. Run focused tests, full npm test and offline eval replay.
Beyond the ownership table, Spec Kit artifacts are required by the constitution and a one-line agentMessages.js exception permits logging empty raw responses for JSON retry validation.
