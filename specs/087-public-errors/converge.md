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

## Behaviour changes to note
1. **MCP approval API errors become generic.** `lib/integrationProposals.js` throws plain `Error`s with fixed text (for example "MCP approval API unavailable; no direct write was attempted"). They carry no `expose`, so an MCP client now sees "The request could not be completed. Nothing was saved." The detail is in stderr. That file is outside this item's list; marking those errors `expose: true` is a one-line follow-up if the client should see them.
2. **Store business errors become generic at the approval gate and in intake rows.** `lib/store.js` throws plain `Error`s for "No patient with id …", "No visit with id …" and the bill-total rule. The tools check costs before proposing (`lib/tools.js`), so the bill rule rarely reaches the gate; a missing id now reads "saving failed: the clinic records could not be updated". Marking them `expose: true` (or code `VALIDATION`) in `lib/store.js` is a follow-up outside this item's files.
3. **`/upload` parse errors** (row above) could get the same `SyntaxError` → "Content is not valid JSON" treatment as the MCP path. Not done, to keep `server.js` edits to the lines this item lists.

## Deviations
- `publicMessage` takes an optional third argument `{ log, context }`, so each site logs the hidden error with its reason code in one call. The two-argument K3 form is unchanged.
- `commitIntake` takes an optional fourth argument `{ log }` (default `logError`) so tests can capture the log. Callers are unchanged.
- `test/approval-security.test.js` expected the leaked `saving failed: disk unavailable`; it now expects the fixed text.
- `test/helpers/failing-store-hooks.js` and `failing-store.js` are new test helpers (module hooks, as in `fake-pg-hooks.js`).

## Final results
Node v24.20.0, macOS, `--test-concurrency=2`:

| Suite | Result |
|---|---|
| New tests (`test/public-error*.test.js`) | 14: 14 pass (unit 5, integration 6, e2e 3) |
| `npm test` with PostgreSQL 16 (throwaway `vet-pg-r10-87` on 127.0.0.1, random port, generated password, removed afterwards) | 1348 tests: 1348 pass, 0 fail, 0 skipped |
| `npm run test:eval -- --replay` | PASS: capture 100.00%, safety 100.00%; 36 cases |
| `npm run test:eval -- --suite rx --replay` | PASS: Rx 24 cases, every count at 100% |
| `npm run test:browser` (regression only; no UI change; `QA_CHROME` = local Chrome) | 49 tests: 49 pass |
| `npm run test:docker` | not run: not required for #87 |

