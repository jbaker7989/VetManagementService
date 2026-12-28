# Convergence for #193

| AC | Unit | Integration | End-to-end | Evidence |
| --- | --- | --- | --- | --- |
| AC1 | `model-data-governance.test.js` checks the frozen inventory against the registry and rendered document. | The same file captures chat, intake and Rx tool results, tool errors and specialist prompts, including a nested legacy record. | `model-data-governance-e2e.test.js` checks HTTP chat and signed-in Ask Rx with a real datastore and recording sessions. `multi-agent-rx.test.js` checks the Rx prompt retains the role and omits the staff ID. | Structured data guard passes. Policy for the current workflow fields and sensitive text is pending. |
| AC2 | `model-data-governance.test.js` tests confirmed, missing, false and malformed flags for single pins and a failover list. | Existing `production-mode-integration.test.js` covers production app construction and staff requirements. | `model-data-governance-e2e.test.js` verifies process refusal before serving. | Pass. Operators verify provider account controls and attest to both settings. |
| AC3 | `model-data-governance.test.js` checks required note fields and operator variable names. | The note lists the values the owner needs to supply. | No HTTP behavior. | Draft passes the documentation check. Deployment values remain pending. |

## Evidence

- `evidence/red.log` records 21 passes and nine intended failures on the base implementation. `evidence/red-specialist.log` isolates a further nested-field disclosure with one intended failure.
- `evidence/green.log` records 49 passes, including the legacy visit note regression. `evidence/gates.log` records the targeted regression commands, audit and diff check.

## Pending decisions and release evidence

- **Blocker for AC1.** Decide whether the current permitted contexts can continue to use owner contact, owner names, staff display names and prices, and how to handle sensitive text embedded in otherwise-inventoried fields. See `clarify.md`.
- **Important for AC3.** Fill `[owner to confirm: provider]`, `[owner to confirm: region]`, `[owner to confirm: retention]`, and `[owner to confirm: terms]` before publishing this as the clinic’s deployment notice.
- The clinical and Rx digests both change. Both cover the edited `lib/tools.js` and `lib/modelViews.js` and now include `lib/modelDataInventory.js`. Rx also covers the edited `lib/rxAgent.js` and `lib/rx/behavior.js`. The clinical digest builder’s file list changed in `lib/eval/clinicalReport.js`. Production eligibility requires current live reports for the deployed models.
