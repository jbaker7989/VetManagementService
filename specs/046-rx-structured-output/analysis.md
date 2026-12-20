# Analysis

The shared contract is preserved for #44's route and #47's deterministic dose module.
The only audit vocabulary change is adding validation as a message kind. Existing appendAgentMessage
therefore supplies durable evidence using the existing storage authority; no schema migration is needed.
An additional audit event uses existing allowed metadata and links to that validation row.
If it cannot commit, the answer remains withheld even if the raw response is already durable.

Option shape errors are dropped independently, while invalid top-level fields trigger correction.
The returned object always contains code-derived rejection counts and catalog metadata. Label quotes
are compared against full text; there is no fuzzy matching, unit conversion, punctuation folding,
case folding, or word reordering. Clinical-knowledge cautions remain agentic, as scoped by #46.
