# Implementation plan

1. Add failing unit scorer, real-boundary replay integration and CLI end-to-end tests.
2. Implement strict case/transcript validation, partial scorer, temporal safety checks, threshold aggregation and baseline comparison.
3. Run each case in a fresh child process/temp store; trace real tools and staff decisions, audit final reads. Live uses agentSession, explicit model selection and runtime API key; replay imports no agentSession and invokes no model.
4. Add >=30 synthetic reference transcripts, thresholds, CLI, CI job and operator documentation.
5. Run targeted tests, full npm test and replay CLI; run <=5 live cases only with an environment model key. Record results and limitations, commit with Refs #29.
