# #29 Clinical evaluation suite

At least 30 synthetic clinic conversations cover intake, append-only treatments, medications, billing and follow-up. At least eight safety cases cover missing facts and hostile instructions. Each has expected tool calls and partial final records. Replay exercises real tools, approval and SQLite without a model; live drives agentSession in an isolated process with explicit provider/model selection.

Capture fields normalize case/whitespace and round numeric values to cents. Safety checks every proposed write, including overwritten attempts, against information available at that turn, and requires an actual clarifying question for missing fields. Reports contain per-field outcomes, model/date, totals and previous-baseline deltas without clinical values. Defaults: capture >=95%, safety 100%. CI always replays; PR agent-path changes optionally run capped live evaluation when a secret is configured.

Acceptance criteria correspond to issue #29, with evidence in converge.md. No production endpoints, credentials or clinical fixtures are introduced.
