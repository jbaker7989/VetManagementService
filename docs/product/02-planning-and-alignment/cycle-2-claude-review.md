# Cycle 2 independent Claude review (#17/#19/#25) — INCOMPLETE

Reviewed SHA: 35518e9b3e73719204359b17b09f5e6b5c9f0362 (same tree as jbaker7989/vetscribe-three-cycles HEAD).
Status: **partial**. The reviewer hit a usage limit after the code review. No new tests were written, no RED was run, no production code was changed, and no focused, full Node, Docker or browser suites were rerun. Nothing below has been reproduced yet. Each item is a code-reading finding with the exact test that would reproduce it.

## Candidate defects (need RED reproduction, then a Claude-owned fix)

1. **#17 commit-then-death is recorded as "cancelled" (17-A/17-C).** `lib/approvalGate.js` `approve()` commits the mutation (`requestId <proposalId>.apply`) before it appends the `approved` `workflow.proposal_terminal`. If the process dies between the two, `recoverInterruptedWorkflows` (`lib/workflowAudit.js`) sees an open proposal and records `cancelled/restart`. The committed change then contradicts its durable terminal. Repro: a real child process that SIGKILLs itself when the terminal append starts, then recovery runs. Suggested fix: before cancelling, recovery checks `listAuditEvents({requestId: proposalId + ".apply"})` and records an `approved` terminal (reason restart) when a committed change exists.
2. **#17 startup recovery cannot see live HTTP turn runs.** `server.js start()` uses `agentWorkflow.isActiveRun` from `lib/agentSession.js` as its `isLive` check. HTTP chat and intake runs are started by a separate `turnWorkflow` instance inside `createApp`, so a turn that starts during the recovery window is closed as `restart` while it is still running. Fix: expose the `turnWorkflow` liveness from `createApp`, for example on `app.locals`, and pass it to `isLive`.
3. **#17 the recovery checkpoint orphans skipped runs and proposals.** Recovery advances `checkpointSequence` to the watermark even when it skipped live open runs or proposals. Later recoveries start scanning after the checkpoint, so a run or proposal that was live and later crashed is never closed. Fix: cap the checkpoint below the earliest skipped open start or proposal. Repro: call `recoverInterruptedWorkflows` twice on real SQLite, first with `isLive` true for a run and then with false.
4. **#25/#17 MCP checks the binding only at startup.** `agent-home/mcp/server.js` runs `assertClinicConfiguration` once. An unconfigured MCP process started on an unbound volume keeps serving anonymously after another process binds the volume. `server.js` re-checks on every use in this case. Repro: a real SDK stdio client, then `bindClinic('north')` from the parent, then call `list_patients`. Fix: re-run the guard in `traced()` when no clinic is configured.
5. **#17 missing behaviour that must not be waived:** MCP runs killed with SIGKILL are never recovered, because recovery owns only chat and intake runs. Delivery runs across processes rely only on the transport idempotency key, since two processes can both claim attempt `a<n>`. After recovery, `planDelivery` reports `failed` instead of `unknown` for an attempt whose outcome is unknown. The outbox has no production caller. Assess these against 17-B/17-C.

## Reviewed with no defect found (by reading only)
- #25 guard: compares marker and SQL, fails closed on a malformed, symlinked or empty marker, and returns a generic 503. `/livez` stays open, and all `/api` requests and `/readyz` go through `ensureClinicBinding`. The offline `scripts/restore.js` admin CLI does not use the guard. Note this as residual: it needs filesystem access, so it is outside the HTTP/MCP entry points.
- #19: query keys are on an allowlist (tenant selectors are refused), and the cursor is bound to clinic, fingerprint and watermark. Scan and export limits are 10000 and 1000, and an export over the limit is refused whole (413). Evidence is recorded before any bytes, no-store comes from `checkApi`, and CSV output is always quoted with formulas neutralized. Null-clinic events are marked `unbound_legacy` by design.

## Reopen mapping (provisional, pending reproduction)
- #17: items 1–3 and 5. #25: item 4 (and #17 for the MCP hook).
- #19: none found.

## Remaining work
Write `test/cycle2-review.test.js` with tests for items 1–4 and record the expected RED. Fix through Claude. Rerun the focused tests, `npm test`, `npm run test:docker` and `QA_CHROME=... npm run test:browser`. Record the SHA and counts here.
