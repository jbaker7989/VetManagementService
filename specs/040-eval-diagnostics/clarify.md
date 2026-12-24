# Clarify

No provider spending authorized by mere credentials. Deterministic synthetic session/provider must exercise real callback path through normal CLI. Separately version additive diagnostic shape. Existing redactPatient is structural; free-text contacts/secrets need conservative policy. Replay source transcript remains executable in memory; persisted captures must be safe and replay-compatible or explicitly document refused capture.

The full batch plan resolves scope. Any newly discovered contract ambiguity that changes acceptance must return to Codex before implementation. No pending user choice prevents writing RED tests.


## Implementation decisions (worker, for Codex review)

- Diagnostics live in `report.diagnostics = { version: 1, bounds, cases }`, not inside `report.cases`, so case scores, baselines and the existing replay-determinism test are unchanged.
- Tool outcomes extend the issue's approved/refused/error with `completed` (reads, which need no approval) and `incomplete` (never finished). `approved` requires the approval gate's durable terminal decision captured via the instrumented workflow.
- New CLI options: `--overwrite`, `--record-dir DIR`, `--recordings DIR` (replay source), `--synthetic script.json`. `--record --overwrite` without a directory targets the reference recordings explicitly.
- Rx `--record` follows the same capture rules; the Rx suite has no tool trace (out of the issue's clinical scope).
- The synthetic provider uses `@earendil-works/pi-ai` `fauxProvider`, a transitive dependency pinned by pi-coding-agent 1.10.0 and imported only in synthetic mode. Making it a direct dependency is a shared package.json decision for Codex.
