# Convergence

## Acceptance criteria and evidence

| AC | Unit | Integration | End-to-end |
| --- | --- | --- | --- |
| AC1 | `hidden-error-unit.test.js` asserts exact reviewed metadata for I/O, PostgreSQL-shaped, aggregate, custom, and non-Error throws. It rejects unsafe codes and correlation values. | `hidden-error-integration.test.js` checks stderr after SQLite rejects a real approval write and after the SDK invokes a failing read tool. | `hidden-error-e2e.test.js` captures both streams from `server.js` and the MCP stdio executable, checks operation names and joins available diagnostic IDs to durable events. |
| AC2 | The unit tests pin fallback, explicit public, allowlisted and Zod messages. | The integration tests pin both SDK tool responses and the durable proposal and tool outcomes. The Rx and specialist tests retain their durable failure assertions. | Exact snapshots cover the chat stream, intake summary, approval 500 and MCP response. Durable snapshots cover the failed chat run, approval apply, shutdown snapshot and MCP tool. |
| AC3 | The formatter runs in isolation with an in-memory log sink. | A SQLite trigger rejects an actual write carrying synthetic clinical data. The same suite uses the SDK's `runToolCall` to execute real patient tools. | The executables run as child processes. Requests use the same Express HTTP routes and MCP stdio protocol as normal clients. |

- [Red run](evidence/red.log), 57 passed, 12 failed, 0 skipped. The HTTP test reached its output assertion after verifying the responses and durable records. Its captured `agent turn failed: hidden from client (io_error)` line contained the synthetic name and URLs.
- [Green run](evidence/green.log), 69 passed, 0 failed, 0 skipped.
- [Gate log](evidence/gates.log). The final targeted suite passed 240 tests, with one PostgreSQL-only case skipped. The full SQLite gate passed 1,799 tests with 47 skipped. Clinical and Rx replays passed 36 and 24 cases, respectively. The dependency audit and diff check passed. The coordinator stopped the final PostgreSQL rerun and assigned full-suite verification to the integration validator.

## Formatter and service audit

| Area | Review result |
| --- | --- |
| HTTP chat and text intake | The shared formatter uses the generated HTTP request UUID. Provider unavailability still uses its value-free response and durable outage event. |
| Structured intake | Confirm and row failures use the request UUID. MCP bulk row failures use the workflow run UUID. Upload parse errors still reach the original uploader under the existing response contract. |
| Approval | The gate logs with the review request UUID, falling back to an existing run or proposal UUID. The model cancellation text, approval failure response and durable workflow are covered by snapshots. Conflicts keep their existing fixed response and audit reason. |
| Clinic and Rx tools | The wrapper identifies the reviewed tool and uses its workflow run UUID where present. Traced read helpers already record failures via the workflow outcome and return fixed model text. |
| Patient status | `lib/patientStatus.js` defines response text and a public prescription error code. It has no diagnostic sink. |
| MCP | The tool wrapper identifies the registered tool and its run UUID. Its upload parser uses fixed refusal text for JSON syntax failures and the upload limit text for other parser refusals. Startup identity verification emits its explicitly exposed configuration guidance or reviewed metadata. |
| Adjacent service diagnostics | Rx, specialist jobs, fee schedule reads, veterinarian errors, late HTTP stream errors, reference-data retries, listener failures, scheduled work and final snapshots, and storage projection errors keep reviewed metadata wherever the sink printed raw exception fields. |
| Existing response and CLI paths | Request parsers and domain refusals that emit approved client responses keep those responses. Integer setting errors retain the setting name and permitted bounds for startup diagnostics. Storage and audit classification, archive delivery summaries, legacy import errors, and roster or registry error construction serve their separate internal and CLI contracts. |

The neighboring files touched during the logging sweep were `lib/agents/jobs.js`, `lib/envConfig.js`, `lib/rxAgent.js`, `lib/scheduledWork.js`, `lib/shutdown.js`, `lib/store.js`, and `docs/devops/storage-authority.md`. The shared shutdown edit changes its final snapshot diagnostic. Regression assertions were also added to `test/ma-autonomy.test.js` and `test/multi-agent-rx.test.js`.

## Open finding

| Severity | Finding |
| --- | --- |
| Important | A clean full PostgreSQL run remains unverified. Earlier attempts recorded timeouts, readiness and scheduling failures, plus a corrected temporary launcher error. The final full attempt was stopped at the coordinator's direction. |
| Nit | A malformed operator-managed agent definition can make the registry throw during Node module loading, before the service installs its normal handlers. Node may report that configuration error as an uncaught stack. Registry documents and runtime workflow input enter through distinct paths. |
