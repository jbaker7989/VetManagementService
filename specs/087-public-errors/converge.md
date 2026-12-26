# Converge: #87 SEC public errors only

## AC → test
| AC | Result | Tests |
|---|---|---|
| AC1 rule | Met. `lib/publicError.js`: `publicMessage`, `reasonCode`, `PUBLIC_CODES`, `REASON_CODES`, `isPublicError`. | unit: `test/public-error.test.js` (5 tests); e2e: "deliberate MCP errors still reach the client" |
| AC2 sites | Met at all four: chat and upload (`turnErrorMessage`), upload confirm, approval `saving failed`, MCP `errorResult`, intake rows. | integration: `test/public-error-integration.test.js` (6 tests); e2e: `test/public-error-e2e.test.js` (3 tests) |
| AC3 proof | Met. The SQLite text with a path gives fixed text in the chat, upload and confirm NDJSON, the model's `upsert_patient` result, the MCP `list_patients`, `find_patient` and `bulk_intake` results and the upload row summary. None contains the path or `SQLITE_IOERR`. The log line carries `(io_error)`. Exposed (`StorageError`) and validation (zod) messages still show. | integration 1–6, e2e 1–2 |
| AC4 sweep | Met. See below. | — |

### Tests in detail
| Level | Test | AC |
|---|---|---|
| Unit | an unmarked internal error returns the fixed fallback, never its text | 1 |
| Unit | exposed errors and allowlisted codes keep their message | 1 |
| Unit | zod validation errors show their field-level issues | 1 |
| Unit | reasonCode returns a closed, value-free code | 1 |
| Unit | a hidden error is logged once with its reason code and a bounded, single-line detail | 1, 3 |
| Integration | chat NDJSON error is generic and the log carries the reason code | 2, 3 |
| Integration | upload NDJSON error is generic when saving the pending intake fails | 2, 3 |
| Integration | upload confirm NDJSON error is generic and logged with a reason code | 2, 3 |
| Integration | the upload row summary shows a fixed reason for a store fault, and exposed errors still show | 2, 3 |
| Integration | the approval tool result the model receives is generic; exposed errors still show | 2, 3 |
| Integration | commitIntake keeps zod validation text but hides other row errors | 2, 3 |
| E2E | an MCP read whose store fails with SQLITE_IOERR returns fixed text and logs the reason code | 2, 3 |
| E2E | an MCP bulk intake whose row writes fail shows a fixed row reason | 2, 3 |
| E2E | deliberate MCP errors still reach the client, without echoing uploaded content | 1 (coordinator condition) |

Red evidence: `evidence/red.log` (14 tests: 13 fail on the leaked text or missing module, the unit file fails to load because `lib/publicError.js` did not exist).

## Sweep: other `err.message` reaching a client (AC4)
**Fixed in this item:**
| Where | Before | Now |
|---|---|---|
| `server.js` `turnErrorMessage` (chat, upload) | `expose` only; logged the raw message with no reason code | `publicMessage`: `expose`, allowlist or zod; log line `agent turn failed: hidden from client (<reason>): …` |
| `server.js` upload confirm | raw `err.message` | fixed text, logged `upload confirm` |
| `lib/approvalGate.js` `saving failed` | raw `err.message` to the model | `publicMessage`, fallback "the clinic records could not be updated", logged `approval apply` |
| `agent-home/mcp/server.js` `errorResult` | raw `err.message` | `publicMessage`, fallback "The request could not be completed. Nothing was saved.", logged to stderr `mcp tool` |
| `agent-home/mcp/server.js` `inputError`, permission refusal | no flag | `expose: true` (coordinator approved) |
| `agent-home/mcp/server.js` bulk_intake parse | `inputError(err.message)`: a JSON `SyntaxError` can quote the uploaded content | "Content is not valid JSON"; the other parse errors are fixed limit messages |
| `lib/intake.js` `commitIntake` rows | raw `err.message` | `publicMessage`, fallback "this row could not be read", logged `upload row` |

**Already safe (not changed):**
| Where | Why |
|---|---|
| `server.js` `sendPage` (`pageOf` errors) | `httpAudit.badRequest`: fixed text, `expose: true` |
| `server.js` rx-recommendation admin (403/409) | `lib/rx/enablement.js` `failure()`: fixed text only |
| `server.js` agent switch, jobs, veterinarians, export, audit history routes | gated on `err.expose`; otherwise "Internal server error" |
| `server.js` roster `rosterFailure` | gated on `expose` with an integer status; the roster's messages name fields, not values |
| `server.js` approve route (`PRESCRIBER_REQUIRED`, `PRESCRIPTION_RECORD_INCOMPLETE`, `PROPOSAL_CONFLICT`) | fixed messages from `lib/approvalGate.js`, `lib/prescriptions.js` and `lib/store.js` |
| `server.js` `/upload` "Could not parse <file>: …" | returns the parse error of the uploader's own content to the same uploader: no internal text. A JSON `SyntaxError` can quote that content back; not changed, because the route is not one of this item's lines (see the note below) |
| `server.js` controlled-substance export query | `badQuery`: fixed text, `expose: true` |
| `server.js` reference data, backup, shutdown, top-level start | operator log only |
| `lib/store.js` `prescriptionProblem` | returns only `PRESCRIPTION_RECORD_INCOMPLETE` messages |
| `lib/auditHistory.js` query and cursor errors | `HistoryRequestError` / `AuditValidationError`: fixed text, `expose: true` |
| `lib/veterinarians.js` roster load and validation | the load error keeps the path in `cause` only; validation names the row and field |
| `lib/intake.js` `issueMessage` | zod issue text (validation) |
| `lib/agents/specialists.js`, `lib/rx/recommendation.js`, `lib/eval/rx.js` | zod issue text of model output, back to the model or the eval |
| `lib/archive/delivery.js`, `lib/storage/legacyImport.js`, `lib/agents/registry.js` | CLI and startup output for operators |
| `agent-home/mcp/server.js` startup refusal | stderr before serving; operator only |
| `lib/tools.js` reads and catalog reads | already fixed text ("The <tool> tool failed; no data was returned.") |

## Follow-up (coordinator task_35a506c2bcfa): deliberate errors show again
The first pass made some deliberate, value-free errors generic, because they carried no `expose`. The coordinator cleared editing their throw sites (and nothing else) in `lib/integrationProposals.js` and `lib/store.js`.

| Throw site | Message | Now |
|---|---|---|
| `lib/store.js` `applyPatient` | `No patient with id <id>` (only the id the caller sent) | `expose: true` |
| `lib/store.js` `applyVisit` | `No visit with id <id>` (only the id the caller sent) | `expose: true` |
| `lib/store.js` `applyVisit` bill total | "Bill total must be at least 0; credit balances are not allowed. Nothing was saved." | `expose: true` |
| `lib/store.js` `applyVisit` `costsError` | list-level problems (not a list, too many lines, bill total) are fixed text | `expose` only for those. A line problem (`Cost amount … for "<item>"`, `Discount "<item>" …`) quotes the caller's item text, so it stays hidden here. The tools (`lib/tools.js`) and the zod schema (`lib/schema.js`) report line problems before a proposal reaches the store |
| `lib/integrationProposals.js` `awaitIntegrationProposal`, `approvalApiBase`, `verifyMcpIdentity` | fixed text such as "MCP approval API unavailable; no direct write was attempted" (10 throw sites) | `expose: true` |

**Not marked:**
- `mcpPermissions` (a startup configuration error).
- The server-side `propose` errors ("Proposal capacity reached", "Proposal not queued", "Proposal could not be recorded"). `server.js` maps those by status and never sends their text.
- The empty `throw new Error()` lines, which are caught inside the same function.

**Tests** (red: `evidence/red-followup.log`, 4 of 4 fail before the throw sites were marked):
| Level | Test | Shows |
|---|---|---|
| Unit | the store's fixed-text and id-only errors are exposed; a cost line that quotes item text is not | `publicMessage` on real store refusals |
| Integration | the model's approval result names the missing id and the bill-total rule | the model, through `upsert_patient` and the gate |
| Integration | an exposed store error reaches the chat NDJSON stream | chat |
| E2E | MCP shows the store's id-only error and the approval API's fixed text | MCP direct-write mode, and clinic mode against a stub approval API that fails with internal text (not shown) |

**Left as is (coordinator decision):** `/upload` "Could not parse <file>: …" only echoes the uploader's own input back to them.

## Validation fix F3 (coordinator task_757d8e6e31df)
**Finding (Codex, important):** a store read that runs before the guarded saving path could still leak to the model. The read was `findPatient` in `approvalGate.propose`, while it builds the proposal. When it threw, `propose` rejected, the tool wrapper passed the rejection on unchanged, and the agent SDK turned the raw message into the model's tool result (`SQLITE_IOERR: /var/lib/vetscribe/clinic.db disk I/O error`). Untraced read tools had the same path.

**Fix (single point, `lib/tools.js`):** `createVetTools` wraps every tool's `execute` (`publicErrors`). A rejection is rethrown as `new Error(publicMessage(err, fallback, { context: "tool <name>", log: logError }))`:
- The fallback for the `upsert_*` tools is "The <tool> tool failed; nothing was saved."
- The fallback for the read tools is "The <tool> tool failed; no data was returned."
- Exposed and validation messages are unchanged.
- `execute` is still called synchronously, so the untraced write path keeps calling `propose` with no await before it.

`lib/approvalGate.js` needed no change.

**Coverage of the other agents:**
- The Rx agent (`lib/rxAgent.js`) gets its tools from `createVetTools`, so it is covered.
- The specialist agents (`lib/agents/specialistSession.js`) run with `noTools: "all"`, so they have no tool path.
- The eval worker uses `createSessionTools`, so it is covered.

**Tests** (`test/public-error-tool-wrapper.test.js`, the SDK's own `runToolCall`; red in `evidence/red-f3.log`, 3 of 4 failing; the fourth guards exposed messages and passed before and after):
| Test | Shows |
|---|---|
| a proposal whose findPatient throws gives the model generic text and logs the reason code | the Codex probe's scenario; log line `tool upsert_patient: hidden from client (io_error)` |
| an untraced read tool that throws gives the model generic text | `list_patients` |
| the Rx agent's consult-scoped read gives the model generic text | `find_patient` in the rx context |
| exposed errors still reach the model through the wrapper and through saving | an exposed error thrown by `findPatient`, and the real store's "No patient with id p-missing" after approval |

**Known, unchanged:** in the traced write path, a `propose` rejection still leaves that tool call's start event without a tool outcome. The run's end records the failure. That is not an error-text issue.

## Deviations
- `publicMessage` takes an optional third argument `{ log, context }`, so each site logs the hidden error with its reason code in one call. The two-argument K3 form is unchanged.
- `commitIntake` takes an optional fourth argument `{ log }` (default `logError`) so tests can capture the log. Callers are unchanged.
- `test/approval-security.test.js` expected the leaked `saving failed: disk unavailable`; it now expects the fixed text.
- `test/helpers/failing-store-hooks.js` and `failing-store.js` are new test helpers (module hooks, as in `fake-pg-hooks.js`).

## Final results
Node v24.20.0, macOS, `--test-concurrency=2`:

| Suite | Result |
|---|---|
| New tests (`test/public-error*.test.js`) | 22: 22 pass (unit 6, integration 12, e2e 4), including the follow-up and F3 |
| `npm test` with PostgreSQL 16 (throwaway `vet-pg-r10-87` on 127.0.0.1, random port, generated password, removed afterwards) | first pass 1348/1348. Follow-up: 1352/1352 pass, 0 skipped. An earlier follow-up run had 1 failure, `ECONNRESET` in `test/ma-autonomy-e2e.test.js`, which is unrelated to this item. That file then passed 3 of 3 times on its own, and the full rerun was clean. F3: 1356/1356 pass, 0 skipped. An earlier F3 run had 2 eval CLI tests cancelled after about 15 minutes, with host load average around 12. `test/eval-diagnostics-e2e.test.js` and `test/eval-replay.test.js` then passed 8 of 8 on their own, and the full rerun was clean |
| `npm run test:eval -- --replay` | PASS: capture 100.00%, safety 100.00%; 36 cases (first pass, follow-up and F3) |
| `npm run test:eval -- --suite rx --replay` | PASS: Rx 24 cases, every count at 100% (first pass, follow-up and F3) |
| `npm run test:browser` (regression only; no UI change; `QA_CHROME` = local Chrome) | 49 tests: 49 pass (first pass; the follow-up changes no UI) |
| `npm run test:docker` | not run: not required for #87 |

